# Changelog

Cada versão do Pulse tem uma tag `vX.Y.Z` e uma release no GitHub com as notas abaixo.
Este arquivo também vai dentro da imagem, então a tela **Sobre** mostra as notas mesmo sem internet.

## v1.2.2 — 2026-12-17

### Correções

- **Sem dados pessoais no repositório.** Exemplos de deploy e de IP passam a usar valores genéricos (`usuario@ip-do-pi`, `192.168.1.10`), e a configuração local do Claude Code (`.claude/settings.local.json`) deixou de ser versionada.

## v1.2.1 — 2026-12-17

### Correções

- **Deploy por tar no Pi.** A extração ainda falhava ao criar pastas novas, porque o tar do Windows grava as pastas sem permissão de escrita. Agora o pacote leva só arquivos (os do git e o `frontend/dist`), e o Pi cria as pastas com as permissões normais.

## v1.2.0 — 2026-12-17

### Novidades

- **Tela Sobre.** O novo botão ⓘ na tela inicial, ao lado de agrupar, filtrar e aparência, abre um painel com a versão do Pulse em execução e as notas de cada release, vindas das releases do GitHub. Se houver uma versão mais nova publicada, aparece um aviso. Sem internet, a tela mostra as notas que vieram com a imagem.
- **Versão real em `/api/health`.** O endpoint e a documentação da API agora informam a versão instalada (antes, sempre "1.0.0").

### Correções

- **Deploy por tar atualiza todos os arquivos.** O tar gerado no Windows grava as pastas como somente leitura, e a extração no Pi falhava em parte dos arquivos (inclusive o `frontend/dist/index.html`), mantendo a interface antiga. Agora o pacote é extraído numa pasta temporária e copiado por cima, e o deploy para se a extração falhar.
- **A pasta `.claude` não vai mais para o Pi.**

### API

- **`GET /api/system/about`:** devolve `version`, `current_tag`, `latest_tag`, `update_available`, `source` (`github` ou `local`) e `releases` (`[{tag, name, date, notes, url, prerelease}]`). Use `?refresh=true` para ignorar o cache de 1 hora.

## v1.1.0 — 2026-12-17

### Novidades

- **Volumes editáveis na aba Config do container.** Agora dá para adicionar, editar e remover volumes, e alternar cada um entre leitura e escrita ou só leitura. As mudanças valem ao clicar em "Salvar e Recriar".
- **Seletor de pastas do Raspberry.** O botão "+ Adicionar volume" abre o navegador de arquivos que já existia. O Pulse sugere o caminho no container (`/data/<nome-da-pasta>`), que pode ser editado. A rota `/api/files/roots` agora informa o caminho real de cada raiz no Pi.
- **Apps com imagem construída no próprio Pi.** Instalar ou atualizar um app agora usa a imagem local quando o download falha. Se a imagem não existir no Pi, o erro do download continua aparecendo.
- **Pulse também na porta 80.** Além da 3000.
- **Wallpaper novo:** Silent Moon.

### Correções

- **"Salvar e Recriar" não perde mais volumes.** Antes só eram copiados os volumes de `HostConfig.Binds`, então volumes criados por compose e volumes anônimos da imagem sumiam ao recriar o container. Agora todas as montagens são preservadas, inclusive o tmpfs.

### Outras mudanças

- **Loja Big Bear:** saiu das lojas padrão.
- **Imagem:** passa a se chamar `pulse-backend:1.1.0`.

### API

- **`GET /api/containers/{id}/config`:** devolve `volumes` (`[{type, source, target, mode}]`).
- **`PUT /api/containers/{id}/config`:** aceita `volumes` opcional (`[{source, target, mode}]`). Sem ele, os volumes atuais ficam como estão.
