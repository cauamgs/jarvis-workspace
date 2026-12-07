# Jarvis WorkSpace

Central de comando para Linux (Electron + React + TypeScript), inspirada no J.A.R.V.I.S.
Organiza as sessões do Claude Code em workspaces e controla o desktop (GNOME/Ubuntu).

Testado no Ubuntu 26.04 com GNOME (Wayland). Outras distribuições com GNOME devem funcionar; a automação
(modo escuro, apagar a tela) é específica do GNOME.

## Instalação

> **Usando o Claude Code?** Abra o Claude na pasta do projeto e peça: *"configure e instale o Jarvis
> seguindo o README"*. As instruções abaixo são escritas para ele seguir passo a passo.

### Requisitos

| Requisito | Como verificar | Como instalar |
|---|---|---|
| **Node.js 22** ou mais novo e npm | `node -v`, `npm -v` | [nvm](https://github.com/nvm-sh/nvm): `nvm install --lts` (sem sudo) |
| **Compilador C++ e Python** (para o `node-pty`) | `g++ --version`, `make --version`, `python3 --version` | `sudo apt install build-essential python3` |
| **git** | `git --version` | `sudo apt install git` |
| **Claude Code CLI** com login feito | `claude --version` | `npm install -g @anthropic-ai/claude-code` e depois `claude` uma vez para fazer login |
| Bandeja do GNOME (AppIndicator) | `gnome-extensions list --enabled \| grep appindicator` | Já vem no Ubuntu. Em outras distros: extensão *AppIndicator and KStatusNotifierItem Support* |
| Opcional: `wpctl` (PipeWire) ou `pactl` | `command -v wpctl pactl` | Já vem no Ubuntu (`wireplumber`); senão `sudo apt install pulseaudio-utils` |
| Opcional: Docker | `docker ps` | [Docker Engine](https://docs.docker.com/engine/install/ubuntu/) e `sudo usermod -aG docker $USER` |

O chat do Jarvis usa o `claude` instalado do usuário (mesma conta, settings, CLAUDE.md e MCPs). Sem ele
o app abre e lista as sessões, mas não conversa.

### Passo a passo

```bash
npm install          # instala dependências e recompila o node-pty para o Electron (postinstall)
npm run typecheck    # opcional: confirma que o código compila
npm run install:app  # gera o .deb, instala com apt (pede sudo) e pergunta se deve iniciar com o sistema
```

Depois abra **Jarvis WorkSpace** pelo menu de aplicativos, ou rode `jarvis-workspace`.

`install:app` fecha uma instância aberta do Jarvis e reinstala o pacote. O pacote coloca o app em
`/opt/Jarvis WorkSpace`, o comando `jarvis-workspace` no PATH e o atalho no menu de aplicativos. Use
`--autostart` ou `--no-autostart` (`npm run install:app -- --autostart`) para não ser perguntado. A opção
também fica no menu da bandeja (**Iniciar com o sistema**), que grava `~/.config/autostart/jarvis-workspace.desktop`.
Quando inicia com o sistema, o Jarvis abre só na bandeja.

Para gerar os pacotes sem instalar: `npm run dist` → `dist/*.AppImage` e `dist/*.deb`
(o AppImage precisa do `libfuse2t64`).

Para desenvolvimento (recarrega ao salvar; usa dados separados e o atalho Ctrl+Alt+Shift+J):

```bash
npm run dev
```

### Primeiro uso

- **Dados** (workspaces, rotinas, memória, índice): `~/.config/Jarvis WorkSpace/`
  (na versão de desenvolvimento: `~/.config/Jarvis WorkSpace (dev)/`).
- **Busca rápida:** **Ctrl+Shift+J** de qualquer lugar. Na primeira vez o GNOME mostra um diálogo pedindo para
  autorizar o atalho do Jarvis: confirme. Se o atalho não responder, veja "Problemas comuns".
- **Central de projetos** procura repositórios Git na home (`~/projeto` e `~/pasta/projeto`), na pasta de
  documentos (`~/Documentos` ou `~/Documents`), em `~/Projects` e `~/Projetos` (até 3 níveis), além das
  pastas das sessões do Claude.
- **Fechar a janela** só a esconde: o Jarvis continua na bandeja. Para sair, use **Sair do Jarvis** no menu da bandeja.

### Problemas comuns

| Sintoma | Causa / solução |
|---|---|
| `npm install` falha em `node-pty` / `gyp` | Faltam compilador ou Python: `sudo apt install build-essential python3`, depois `npm install` de novo |
| `npm run dev` ou o app instalado fecham com erro de *sandbox* / `chrome-sandbox` | O Ubuntu 24.04+ restringe *user namespaces* (AppArmor). O .deb instala o perfil `/etc/apparmor.d/jarvis-workspace`; confira com `sudo aa-status \| grep jarvis`. O `npm run dev` já roda o Electron com `--noSandbox` (ver `package.json`) |
| "Não encontrei o `claude` no seu PATH" no chat | Instale o Claude Code CLI e confirme `claude --version` num terminal novo. O Jarvis lê o PATH de `bash -l -i` (o mesmo do terminal) |
| O ícone não aparece na barra superior | A extensão AppIndicator está desligada: `gnome-extensions enable ubuntu-appindicators@ubuntu.com` |
| Ctrl+Shift+J não abre a busca rápida | No Wayland o atalho passa pelo portal de atalhos do GNOME (`GlobalShortcuts`), que exige o app instalado com o seu `.desktop` (o `npm run dev` cria um oculto, `~/.local/share/applications/jarvis-workspace-dev.desktop`). Se o diálogo de autorização foi recusado, ou outro app usa a combinação, crie um atalho personalizado do GNOME (Configurações → Teclado → Atalhos de teclado → Atalhos personalizados) com o comando `jarvis-workspace --palette`: com o Jarvis aberto, ele abre/fecha a busca rápida |
| Volume não muda | Sem `wpctl` nem `pactl`: `sudo apt install wireplumber` (PipeWire) ou `pulseaudio-utils` |
| "Iniciar Docker" falha | Docker não instalado, ou o serviço precisa de senha (diálogo do sistema). Para listar containers sem sudo: `sudo usermod -aG docker $USER` e entre de novo na sessão |

## Plugar reconhecimento de voz

O comando por voz do macOS foi removido. Para ligar outro motor (ex.: Whisper), o caminho é:

1. Um módulo no processo principal (`src/main/`) que capture o áudio e produza o texto;
2. Mandar o texto para a busca rápida (`palette.ts`), que já executa comandos locais;
3. Na interface, `cleanUtterance()` e `parseCommand()` (`src/renderer/src/commands.ts`) transformam a frase
   ("Jarvis, modo escuro", "abrir sessão X", "volume 30") em comando. Frases que não são comando viram pedido
   para o Claude, como o texto digitado.

## Como funciona

- **Indexador** (`src/main/indexer.ts`) lê, somente leitura:
  - transcripts `~/.claude/projects/<projeto>/<sessionId>.jsonl`;
  - sessões vivas em `~/.claude/sessions/<pid>.json`.
  Cache incremental em `~/.config/Jarvis WorkSpace/session-index.json`.
- **Workspaces** (`src/main/store.ts`) ficam em `workspaces.json` no mesmo diretório e só referenciam IDs de sessão.
  Pastas vinculadas incluem automaticamente as sessões daquele projeto.
- **Chat** (`src/main/chat.ts`) usa o Claude Agent SDK apontando para o `claude` instalado do usuário
  (mesmo login, settings, CLAUDE.md e MCPs). Retoma sessões existentes (`resume`) ou cria novas com ID
  reservado (`sessionId`); pedidos de permissão viram cartões na interface. O processo fecha após 20 min ocioso.
  Na conversa: cartões por ferramenta (diff de Edit, comando/saída de Bash, subagentes ao vivo),
  painel de plano (TaskCreate/TaskUpdate/TodoWrite), tarefas em segundo plano, formulário do
  AskUserQuestion, aprovação de plano (ExitPlanMode), imagens (colar/arrastar/anexar), comandos `/`
  com autocompletar, sugestão do próximo pedido, esforço, medidor de contexto, painel MCP, limites de
  uso, ramificar (`forkSession`), restaurar arquivos (`rewindFiles`, só ou com a conversa) e renomear.
- **Terminal** (`src/main/pty.ts`) roda `claude --resume <id>` (ou `--session-id` para sessões novas) num PTY.

- **Busca rápida** (`src/main/palette.ts`, `src/renderer/src/Palette.tsx`): atalho global **Ctrl+Shift+J**
  (pelo portal `GlobalShortcuts` do xdg-desktop-portal no Wayland)
  (Ctrl+Alt+Shift+J na versão de desenvolvimento) abre um painel flutuante por cima de qualquer app — buscar e abrir
  sessões, Ctrl+↵ envia o texto digitado para a sessão, ou "Nova sessão em …" cria uma sessão já com o pedido.
  Também executa comandos locais (`src/renderer/src/commands.ts`): rotinas, "volume 30", "modo escuro", "abrir firefox".
- **Bandeja** (`src/main/tray.ts`, AppIndicator do GNOME): sessões que precisam de você, em execução e recentes,
  workspaces, "Iniciar com o sistema" (`src/main/autostart.ts`). Fechar a janela só a esconde — chats e terminais
  continuam rodando.
- **Notificações**: pedido de permissão ou turno concluído com o Jarvis fora de foco geram notificação;
  com permissões pendentes o ícone da bandeja ganha um alerta e o título da janela mostra a contagem.

- **Painel do sistema** (`src/main/system.ts`): CPU, memória e swap (`/proc/meminfo`), disco (`/`),
  bateria (`/sys/class/power_supply`), rede das interfaces físicas (`/proc/net/dev`), portas (`lsof`, só dos
  processos do seu usuário), processos (`ps`) e containers Docker, com ações de encerrar/iniciar/parar/logs.
- **Central de projetos** (`src/main/projects.ts`): repositórios Git descobertos automaticamente, status,
  diffs, commits, branches, fetch/pull e atalhos para GitHub/GitLab, VS Code e sessões do Claude.
- **Automação** (`src/main/automation.ts`): apps do menu (arquivos `.desktop` de `~/.local/share/applications`,
  `/usr/share/applications`, Flatpak e Snap), abertos com `gtk-launch` e fechados com SIGTERM (`flatpak kill` para
  Flatpak); volume (`wpctl`, ou `pactl`); modo escuro (`gsettings` `color-scheme` e a variante `-dark` do tema Yaru);
  apagar a tela (protetor de tela do GNOME, que bloqueia a sessão se o bloqueio estiver ativo); e rotinas com
  vários passos, disparadas pela busca rápida ou pelo módulo Automação.

- **Centro de operações** (`src/main/ops.ts`, `components/ops/OfficeView.tsx`): planta holográfica onde cada
  workspace é uma sala e cada sessão ativa do Claude (Jarvis ou terminal, ativa nos últimos 20 min) é um
  agente na sua mesa. O estado vem do fim do transcript de cada sessão: lendo arquivos → Núcleo de dados,
  comandos → Terminais, web → Uplink, editando/pensando na mesa, subagentes como drones, âmbar quando espera
  permissão nos chats do Jarvis. Só acompanha enquanto a tela está aberta; 30 fps em foco, 2 fps fora.
- **Arquivos entregues** (`src/main/files.ts`, `FileCards.tsx`): arquivos que o Claude entrega aparecem na conversa
  com prévia — imagem, vídeo e áudio (com avanço via Range), PDF, texto/código — e botões Abrir/Pasta. Vale para o
  `SendUserFile` (histórico) e para a ferramenta `enviar_arquivo` do servidor MCP do Jarvis (os
  chats do Jarvis não têm o `SendUserFile`). Só caminhos que apareceram numa entrega podem ser lidos, pelo
  protocolo interno `jarvis-file://`.
- **Memória** (`src/main/search.ts`, `memory.ts`, `summary.ts`, `mcp.ts`, módulo Memória na interface):
  - **Busca nas conversas:** índice de texto de todas as sessões (pedidos, respostas e um resumo de cada ferramenta,
    sem resultados de ferramentas), incremental e guardado em `search/`. Termos sem acento/maiúscula, "frase exata".
    Também pela busca rápida: "buscar migration postgres".
  - **Cadernos dos workspaces:** notas em Markdown por workspace (`memory/<id>.md`). Entram no prompt de sistema
    de toda sessão nova do chat do Jarvis daquele projeto. O módulo também mostra (só leitura) o CLAUDE.md e as
    memórias automáticas do Claude de cada projeto do workspace.
  - **Resumo de passagem:** botão ✦ Resumo na sessão. Uma chamada avulsa ao Claude (sem ferramentas, sem gravar
    sessão) escreve objetivo, o que foi feito, decisões, estado e próximos passos; "Continuar em nova sessão" abre uma
    sessão limpa a partir dele. Guardado em `summaries/`.
  - O servidor MCP do Jarvis expõe tudo isso ao Claude (ver Lab MCP).
- **Lab MCP** (`src/main/mcp.ts`, `src/main/mcpLab.ts`, módulo Lab MCP):
  - **Servidor MCP do Jarvis:** HTTP em `127.0.0.1:47821/mcp` (dev: 47822) com token (`mcp-token`). Ferramentas:
    `buscar_conversas`, `ler_conversa`, `memoria_workspace`, `anotar_memoria`, `contexto_projeto`,
    `estado_ambiente`, `logs_container`, `quem_alterou`, `enviar_arquivo`. Nos chats do Jarvis as ferramentas de leitura
    rodam sem pedir permissão (`anotar_memoria` pede). Os chats do Jarvis já o recebem; "Conectar ao Claude Code"
    roda `claude mcp add --scope user` para que sessões do terminal também o tenham.
    Só funciona com o Jarvis aberto.
  - **Atividade:** cada ferramenta que o Claude chamou no servidor do Jarvis, com argumentos, tempo e resposta.
  - **Servidores do Claude Code:** lista (só leitura, segredos mascarados) os servidores dos escopos usuário e local
    (`~/.claude.json`) e dos `.mcp.json` dos projetos; conecta como cliente (stdio, HTTP ou SSE) para listar e testar
    ferramentas com um formulário gerado do schema. Ferramentas que não são somente leitura pedem confirmação.

Os formatos do Claude são internos e podem mudar — o Jarvis nunca escreve neles.
