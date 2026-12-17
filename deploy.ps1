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
        @"
services:
  pulse-backend:
    build:
      context: .
      dockerfile: Dockerfile
    image: pulse-backend:1.1.0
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
        tar -czf $tmpTar --exclude=node_modules --exclude=.vite --exclude=__pycache__ --exclude=data --exclude=.git .
        scp $tmpTar "$($Target):/tmp/pulse_deploy.tar.gz"
        ssh "$Target" "chmod -R u+rwX $RemoteDir 2>/dev/null || true; tar --no-same-permissions -xzf /tmp/pulse_deploy.tar.gz -C $RemoteDir && chmod -R u+rwX $RemoteDir && rm -f /tmp/pulse_deploy.tar.gz"
        Remove-Item -Force $tmpTar -ErrorAction SilentlyContinue
    }
    ssh "$Target" "cd $RemoteDir && docker compose up -d --build --remove-orphans"
    $AccessUrl = $Target.Split('@')[-1]
}

Write-Host "`nPulse Deployed! Access: http://$($AccessUrl):3000" -ForegroundColor Green
