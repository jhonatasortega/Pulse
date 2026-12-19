# Instalação do Pulse

Passo a passo para instalar o Pulse num Raspberry Pi (ou em qualquer Linux com Docker).

## Requisitos

- Raspberry Pi 4 ou 5 (ou outro computador Linux) com sistema de **64 bits** (arm64 ou amd64).
- **Docker** com o plugin **docker compose**. No Raspberry Pi OS / Debian, siga o guia oficial:
  <https://docs.docker.com/engine/install/debian/>. Para usar o Docker sem `sudo`:
  `sudo usermod -aG docker $USER` e entre de novo na sessão.
- **git**: `sudo apt install -y git`.
- Porta **3000** (e **80**, se quiser abrir sem digitar a porta) livre no Pi.

Confira:

```bash
docker --version
docker compose version
```

## 1. Baixar e subir o Pulse no Pi

```bash
git clone https://github.com/jhonatasortega/Pulse.git
cd Pulse
docker compose up -d --build
```

A primeira subida compila a imagem e pode levar alguns minutos no Pi.

> No Raspberry Pi, o serviço `pi-setup` liga o controle de memória dos containers (cgroup) no
> `/boot/firmware/cmdline.txt` na primeira vez. Reinicie o Pi uma vez depois disso
> (`sudo reboot`) para as métricas de memória aparecerem.

### Alternativa: mandar de outro computador

Com SSH configurado para o Pi, a partir da pasta do Pulse no seu computador:

```bash
./deploy.sh usuario@ip-do-pi            # Linux / macOS
./deploy.ps1 usuario@ip-do-pi           # Windows (PowerShell)
```

Os scripts copiam os arquivos, sobem o Pulse e, no primeiro início, mostram a senha inicial do admin.

## 2. Pegar a senha inicial do admin

O Pulse **não tem senha padrão**. No primeiro início, ele cria o usuário `admin` com uma senha
aleatória, guarda só o hash (em `data/users.json`) e mostra a senha **uma única vez** no log:

```bash
docker logs pulse_backend 2>&1 | grep -A4 "primeiro acesso"
```

Você vai ver algo assim:

```
  Pulse: primeiro acesso
  Usuário: admin
  Senha:   (a senha gerada aparece aqui)
```

## 3. Entrar e trocar a senha

1. Abra `http://ip-do-pi:3000` no navegador.
2. Entre com o usuário `admin` e a senha do log.
3. O Pulse pede uma senha nova na hora (mínimo de 8 caracteres). Depois disso, a senha gerada deixa de valer.

Para trocar de novo depois: **Usuários > Trocar senha**. Na mesma tela o admin cria outros usuários
(`admin` ou `viewer`, só leitura).

## 4. Perdeu a senha?

Gere uma nova senha aleatória para o admin direto no Pi:

```bash
docker exec -it pulse_backend python /app/reset_admin_password.py
```

Para outro usuário, passe o nome: `... reset_admin_password.py nome_do_usuario`.
A senha nova aparece só nessa saída; ao entrar, o Pulse pede para trocá-la.

## Modo chave única (opcional)

Se preferir uma chave fixa em vez de usuários, defina `PULSE_API_KEY` no ambiente antes de subir
(por exemplo num arquivo `.env` ao lado do `docker-compose.yml`, que não deve ir para o git):

```bash
echo "PULSE_API_KEY=$(openssl rand -base64 24)" > .env
docker compose up -d
```

Com `PULSE_API_KEY` definida e nenhum usuário criado, o Pulse não gera o admin.

## Onde ficam os dados

Tudo o que o Pulse guarda fica na pasta `data/` ao lado do `docker-compose.yml`
(usuários, apps instalados, cache da loja, ícones). Faça backup dessa pasta antes de reinstalar o Pi.

## Atualizar

- Pela pasta do Pulse no Pi: `git pull && docker compose up -d --build`.
- Ou de outro computador: rode o `deploy.sh` / `deploy.ps1` de novo.

O painel **Sobre** (tela inicial) mostra a versão instalada e avisa quando há versão nova.
