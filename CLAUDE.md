# Jarvis WorkSpace

App Linux (Electron + React + TypeScript) que organiza as sessões do Claude Code e controla o desktop GNOME
(Ubuntu). Esta é a versão Linux, mantida na branch `linux`; não há suporte a macOS aqui.

## Para configurar/instalar

Siga a seção **Instalação** do `README.md`, na ordem:

1. Confira cada requisito da tabela antes de instalar qualquer coisa. Se faltar algo, diga ao usuário
   o que vai instalar e por quê. Comandos com `sudo` (apt) o próprio usuário roda.
2. `npm install`, depois `npm run install:app` (pede sudo para o `apt install` do .deb), depois abra o app.
3. Em caso de erro, consulte "Problemas comuns" no README antes de improvisar.

## Regras

- Nunca escreva nos arquivos internos do Claude (`~/.claude/projects`, `~/.claude/sessions`). O Jarvis só os lê.
- Dados do Jarvis: `app.getPath('userData')` (`~/.config/Jarvis WorkSpace`, ou `… (dev)` no `npm run dev`).
- Nada de APIs ou ferramentas do macOS (osascript, `open -a`, pmset, `app.dock`, `~/Library`, Swift).
- Comandos: `npm run dev` (desenvolvimento), `npm run typecheck`, `npm run dist` (AppImage e .deb),
  `npm run install:app` (empacota e instala o .deb).

## Git

- A versão Linux vive na branch `linux`, que nunca é mesclada na `main` (versão macOS). Trazer novidades da
  `main` para a `linux` é permitido (`git merge main`), resolvendo o que for específico do macOS.
- Em forks, mudanças voltam ao repositório original (`cauamgs/jarvis-workspace`) por Pull Request
  para a branch `linux` (nunca para a `main`).
- Quem faz commit e push é o usuário; não commite sem ele pedir.
