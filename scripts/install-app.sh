#!/usr/bin/env bash
# Empacota o Jarvis WorkSpace como .deb e instala no Ubuntu:
#   - app em /opt/Jarvis WorkSpace, comando `jarvis-workspace` e atalho no menu de aplicativos
#     (/usr/share/applications/jarvis-workspace.desktop), criados pelo próprio pacote;
#   - opcional: iniciar com o sistema (~/.config/autostart/jarvis-workspace.desktop).
# Uso: ./scripts/install-app.sh [--autostart | --no-autostart]
# Pede a senha do sudo para o apt install do pacote (que também instala o perfil do AppArmor).
set -euo pipefail
cd "$(dirname "$0")/.."

AUTOSTART=ask
for arg in "$@"; do
  case "$arg" in
    --autostart) AUTOSTART=yes ;;
    --no-autostart) AUTOSTART=no ;;
    *) echo "Opção desconhecida: $arg" >&2; exit 2 ;;
  esac
done

unset ELECTRON_RUN_AS_NODE
npx electron-vite build
npx electron-builder --linux deb

VERSION="$(node -p "require('./package.json').version")"
DEB="$(ls -t dist/jarvis-workspace_"${VERSION}"_*.deb | head -1)"
echo "→ Pacote: $DEB"

# Fecha a versão instalada (se estiver aberta) para o apt poder substituir os arquivos.
if pkill -TERM -x jarvis-workspace 2>/dev/null; then
  sleep 2
fi

sudo apt install -y --reinstall "./$DEB"

# Ubuntu 24.04+ restringe user namespaces (AppArmor) e o sandbox do Electron precisa deles:
# o pacote instala /etc/apparmor.d/jarvis-workspace no postinst. Só confere.
APP_DIR="/opt/Jarvis WorkSpace"
RESTRICT="$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)"
if [[ "$RESTRICT" == "1" && ! -f /etc/apparmor.d/jarvis-workspace && ! -u "$APP_DIR/chrome-sandbox" ]]; then
  echo "⚠ O perfil do AppArmor não foi instalado: o app pode fechar com erro de sandbox. Veja 'Problemas comuns' no README." >&2
fi

AUTOSTART_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/jarvis-workspace.desktop"
if [[ "$AUTOSTART" == "ask" ]]; then
  if [[ -t 0 ]]; then
    read -r -p "Iniciar o Jarvis com o sistema (fica na bandeja)? [s/N] " answer
    [[ "$answer" =~ ^[sSyY] ]] && AUTOSTART=yes || AUTOSTART=no
  else
    AUTOSTART=no
  fi
fi
if [[ "$AUTOSTART" == "yes" ]]; then
  mkdir -p "$(dirname "$AUTOSTART_FILE")"
  cat >"$AUTOSTART_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=Jarvis WorkSpace
Comment=Central de comando para sessões do Claude Code
Exec="$APP_DIR/jarvis-workspace" --hidden
Icon=jarvis-workspace
Terminal=false
X-GNOME-Autostart-enabled=true
EOF
  echo "✔ Iniciar com o sistema: ativado ($AUTOSTART_FILE)"
elif [[ "$AUTOSTART" == "no" && -f "$AUTOSTART_FILE" ]]; then
  rm -f "$AUTOSTART_FILE"
  echo "✔ Iniciar com o sistema: desativado"
fi

echo "✔ Instalado. Abra pelo menu de aplicativos (Jarvis WorkSpace) ou rode: jarvis-workspace"
