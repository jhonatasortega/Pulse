param (
    [Parameter(Mandatory=$false)]
    [string]$Target,

    [Parameter(Mandatory=$false)]
    [string]$RemoteDir = ""
)

$ErrorActionPreference = "Stop"

if (Get-Command npm -ErrorAction SilentlyContinue) {
    Write-Host "==> Compilando frontend localmente para deploy rápido..." -ForegroundColor Cyan
    Push-Location "frontend"
    try {
        if (-not (Test-Path "node_modules")) { npm ci --no-audit --no-fund }
        npm run build
    } finally {
        Pop-Location
    }
}

if (-not $Target) {
    if (-not $RemoteDir) { $RemoteDir = "C:\pulse_deploy" }
    Write-Host "==> Deploying Pulse LOCALMENTE (Windows Mode)" -ForegroundColor Magenta

    if (-not (Test-Path $RemoteDir)) {
        New-Item -ItemType Directory -Path $RemoteDir -Force | Out-Null
    }

    Write-Host "==> Sincronizando arquivos para $RemoteDir..." -ForegroundColor Cyan
    robocopy . $RemoteDir /MIR /XD node_modules .vite __pycache__ data .git /XF *.pyc /R:2 /W:5 /NFL /NDL /NJH /NJS | Out-Null

    Push-Location $RemoteDir
    try {
        Write-Host "==> Ajustando docker-compose.yml para Windows..." -ForegroundColor Yellow
        $PulseVersion = (Get-Content VERSION -Raw).Trim()
        @"
services:
  pulse-backend:
    build:
      context: .
      dockerfile: Dockerfile
    image: pulse-backend:$PulseVersion
    container_name: pulse_backend
    ports:
      - "3000:3000"
    volumes:
      - ./data:/app/data
      - ./apps/templates:/app/apps/templates
      - /var/run/docker.sock:/var/run/docker.sock
    environment:
      - PYTHONUNBUFFERED=1
      - PULSE_DATA_DIR=/app/data
    restart: unless-stopped
    labels:
      - pulse.managed=false
      - pulse.core=true
"@ | Set-Content (Join-Path $RemoteDir "docker-compose.yml") -Encoding UTF8

        Write-Host "==> Iniciando Docker Compose..." -ForegroundColor Cyan
        docker compose up -d --build --remove-orphans
        $AccessUrl = "localhost"
    } finally {
        Pop-Location
    }
} else {
    if (-not $RemoteDir) { $RemoteDir = "~/pulse" }
    Write-Host "==> Deploying Pulse to ${Target}:${RemoteDir}" -ForegroundColor Cyan
    ssh "$Target" "mkdir -p $RemoteDir"
    if (Get-Command rsync -ErrorAction SilentlyContinue) {
        rsync -avz --progress --exclude 'node_modules' --exclude '.vite' --exclude '__pycache__' --exclude '*.pyc' --exclude 'data/' --exclude '.git' . "$($Target):$RemoteDir/"
    } else {
        $tmpTar = Join-Path $env:TEMP "pulse_deploy.tar.gz"
        # Só arquivos, sem entradas de pasta: o tar do Windows grava as pastas como
        # r-x e o tar do Pi não conseguiria escrever dentro delas.
        $fileList = Join-Path $env:TEMP "pulse_deploy_files.txt"
        $files = @(git ls-files --cached --others --exclude-standard) + @(Get-ChildItem frontend/dist -Recurse -File | Resolve-Path -Relative | ForEach-Object { $_ -replace '\\', '/' -replace '^\./', '' })
        $files = $files | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) -and $_ -notmatch '^(\.claude|data)/' } | Sort-Object -Unique
        [IO.File]::WriteAllLines($fileList, [string[]]$files)
        tar -czf $tmpTar -T $fileList
        if ($LASTEXITCODE -ne 0) { throw "Falha ao empacotar o Pulse" }
        Remove-Item -Force $fileList -ErrorAction SilentlyContinue
        scp $tmpTar "$($Target):/tmp/pulse_deploy.tar.gz"
        if ($LASTEXITCODE -ne 0) { throw "Falha ao copiar o pacote para $Target" }
        # O tar do Windows grava as pastas como r-x. Extrair direto por cima falhava
        # em parte dos arquivos, então: extrai numa pasta temporária, libera escrita
        # e copia por cima (sem tocar em data/, que é do root).
        $remoteCmd = @(
            "set -e",
            "rm -rf /tmp/pulse_stage",
            "mkdir -p /tmp/pulse_stage",
            "tar --no-same-permissions --no-overwrite-dir --warning=no-unknown-keyword -xzf /tmp/pulse_deploy.tar.gz -C /tmp/pulse_stage",
            "chmod -R u+rwX /tmp/pulse_stage",
            "chmod u+rwx $RemoteDir",
            "find $RemoteDir -mindepth 1 -maxdepth 1 ! -name data -exec chmod -R u+rwX {} +",
            "cp -rT /tmp/pulse_stage $RemoteDir",
            "rm -rf /tmp/pulse_stage /tmp/pulse_deploy.tar.gz"
        ) -join "; "
        ssh "$Target" $remoteCmd
        if ($LASTEXITCODE -ne 0) { throw "Falha ao extrair o pacote em ${Target}:$RemoteDir" }
        Remove-Item -Force $tmpTar -ErrorAction SilentlyContinue
    }
    ssh "$Target" "cd $RemoteDir && docker compose up -d --build --remove-orphans"
    $AccessUrl = $Target.Split('@')[-1]
    # Só no primeiro início: o Pulse mostra a senha gerada do admin uma vez no log
    Start-Sleep -Seconds 5
    ssh "$Target" "docker logs pulse_backend 2>&1 | grep -A4 'Pulse: primeiro acesso' | tail -5"
}

Write-Host "`nPulse Deployed! Access: http://$($AccessUrl):3000" -ForegroundColor Green
