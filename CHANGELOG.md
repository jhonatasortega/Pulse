# Changelog

Cada versão do Pulse tem uma tag `vX.Y.Z` e uma release no GitHub com as notas abaixo.
Este arquivo também vai dentro da imagem, então a tela **Sobre** mostra as notas mesmo sem internet.

## v1.3.4 — 2026-12-19

### Segurança

- **A senha não aparece mais em URL nem no log.** O painel mandava usuário e senha na URL das conexões em tempo real (métricas, logs, terminal), e o log do Pulse mostrava essa URL com a senha. Agora as credenciais vão num cabeçalho da conexão, e os downloads de arquivo usam um link que vale uma vez só, por um minuto. O Pulse não aceita mais senha na URL, e o log esconde qualquer senha, chave ou link de download que apareça numa URL.

### Novidades

- **Editar portas e ícone depois de instalar.** Em **Configurar** (apps da loja e instalados à mão) e na aba **Config** de um container, dá para mudar as portas publicadas (porta no Raspberry → porta no container); o Pulse recria o container com as portas novas e o botão **Abrir** acompanha a porta. O ícone também pode ser trocado ali, inclusive nos apps de vários serviços.
- **Arquivos: seleção e ações em massa.** Um clique seleciona, o duplo clique continua abrindo. Ctrl/⌘ soma ou tira itens, Shift seleciona um intervalo, e há caixas de marcar (com "selecionar tudo"). Com itens selecionados: **Copiar para…** e **Mover para…** (a pasta de destino é escolhida numa janela do Pulse; pastas vão inteiras) e **Excluir** (com uma confirmação que mostra quantos e quais). Copiar, Recortar e Colar do menu do botão direito também valem para a seleção inteira. Se já existir no destino um item com o mesmo nome, o Pulse pergunta antes, com a opção de substituir ou pular. Copiar para a mesma pasta cria "nome (cópia)". Esc limpa a seleção.
- **Ícone do atualizador:** o container `pulse_updater` aparece com o logo do Pulse e um selo de atualização.

### Correções

- **A tela de atualização não fica mais presa em "atualizando".** Cada verificação desiste depois de 5 segundos, e a tela recarrega sozinha assim que o Pulse novo responde; passando de 10 minutos, mostra o erro na própria janela.
- O `index.html` não fica mais guardado em cache pelo navegador, então a interface nova aparece logo depois de atualizar.
- A mensagem de abertura no log mostra a versão de verdade, em vez de "Version 1.0.0".

## v1.3.3 — 2026-12-19

### Melhorias

- **Sem janelinhas do navegador.** As confirmações (remover usuário, arquivo, container, app, loja, rede, desmontar disco, atualizar um app ou o Pulse) agora aparecem numa janela do próprio Pulse, com o botão dizendo o que vai acontecer. Ao remover um app, apagar os dados virou uma caixa de marcar na mesma janela, em vez de uma segunda pergunta.
- **Erros dentro do Pulse.** Os avisos de erro aparecem num aviso no canto da tela ou no próprio formulário (renomear, nova pasta, nova loja, configuração do container), em vez de um alerta do navegador.
- **Copiar caminho** copia direto e mostra "Copiado"; se o navegador não deixar copiar, o caminho aparece num aviso na tela.

## v1.3.2 — 2026-12-19

### Novidades

- **Barra de progresso ao atualizar pelo app.** No painel **Sobre**, a atualização mostra as etapas Baixar, Trocar, Verificar e Pronto, com a porcentagem e os MB baixados da imagem nova. Vale a partir da próxima atualização depois desta, porque quem instala a 1.3.2 ainda é a tela da versão anterior.

### Correções

- **A interface não fica mais velha depois de atualizar pelo terminal.** Um `frontend/dist` antigo esquecido na pasta do Pulse (de um deploy anterior) entrava na imagem nova, e a tela continuava a de antes, como os papéis de parede antigos em **Aparência**. Agora o build só usa um `frontend/dist` feito para a mesma versão; em qualquer outro caso, compila a interface de novo.
- O `deploy.ps1` usa a versão do arquivo `VERSION` na tag da imagem, em vez de uma versão fixa antiga.

## v1.3.1 — 2026-12-19

### Correções

- **O HD externo não some mais quando o Pulse reinicia ou atualiza.** Um disco NTFS montado pelo Pulse dependia de um processo que morria junto com o container do Pulse, então recriar o container (atualizar, fazer deploy ou reiniciar) derrubava a montagem e o disco sumia da lista. Agora a montagem é feita pelo sistema do Pi e continua de pé. Ao iniciar, o Pulse também monta de novo os discos do `/etc/fstab` em `/mnt` ou `/media` que estão ligados mas pararam de funcionar, então os discos montados em versões anteriores voltam sozinhos.
- **`docker compose up --build` não falha mais com "permission denied"** por causa de dados de apps guardados dentro da pasta do Pulse (como uma pasta de banco de dados em `apps/`). Só o que a imagem usa entra no build.

## v1.3.0 — 2026-12-19

### Novidades

- **Atualizar o Pulse pelo app.** Quando há uma versão nova, o painel **Sobre** mostra **Atualizar para vX.Y.Z** (só admin). O Pulse baixa a imagem pronta da release no GitHub Container Registry sem sair do ar, troca o próprio container mantendo volumes, portas, redes e configuração, e volta a versão anterior sozinho se a nova não responder. Cada release publicada passa a gerar a imagem para arm64 e amd64.
- **Apps de vários serviços.** O Pulse instala um docker-compose inteiro como um app só (`docker compose -p`), gera as chaves que o compose pede na instalação e guarda o compose e o `.env` em `data/apps/<app>/`. Em **Configurar**, dá para editar os dois e reaplicar tudo, mantendo as chaves. Em **Instalar Manualmente**, um compose com vários serviços ganha **Instalar o compose inteiro**.
- **App Serviços de IA na loja.** Code Sandbox do n8n e SearXNG na rede `pulse_default`, sem portas expostas e com as chaves geradas na instalação.
- **Senha do admin gerada na instalação.** No primeiro início, o Pulse cria o usuário `admin` com uma senha aleatória e mostra a senha uma vez no log. No primeiro login, pede uma senha nova. Perdeu? `docker exec -it pulse_backend python /app/reset_admin_password.py`. Passo a passo no novo `INSTALL.md`.
- **Redes de um app.** A tela **Config** de qualquer container permite entrar e sair de redes do Docker na hora, e a escolha continua valendo quando o Pulse recria ou atualiza o app. **Instalar Manualmente** lista as redes existentes (como `pulse_default`) e aceita redes extras.
- **Ícone de qualquer app**, inclusive os subidos por compose no terminal: URL ou imagem enviada, na tela **Config** do container.
- **Gerenciador de arquivos:** botões **Copiar caminho** e **Abrir terminal aqui** (o terminal já abre na pasta).
- **Plugin `docker compose`** na imagem do Pulse, para usar no terminal.
- **Papéis de parede próprios** (Silent Moon e Vallerian) servidos pelo Pulse, no lugar das fotos de sites externos.

### Melhorias

- **Loja mais rápida.** A lista de cada loja fica guardada em disco e no navegador, abre na hora e se atualiza em segundo plano; os downloads são condicionais (não baixam de novo o que não mudou), as respostas vão comprimidas e a grade carrega em páginas.
- **Recriar um container mantém todas as redes**, com os nomes (aliases) de cada uma.

### Segurança

- Um Pulse recém-instalado não fica mais aberto sem login até alguém criar a conta.

### Para desenvolvedores

- **CI** em todo PR para a `main`: build do backend, do frontend e da imagem arm64 e amd64.
- O frontend da imagem é compilado na plataforma de quem faz o build, sem emulação.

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
