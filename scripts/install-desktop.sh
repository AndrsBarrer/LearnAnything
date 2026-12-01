#!/usr/bin/env bash
# Adds Learn Anything to your Linux app menu, or removes it with --uninstall.
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ENTRY="${APPS_DIR}/learnanything.desktop"

refresh() { command -v update-desktop-database >/dev/null && update-desktop-database "$APPS_DIR" 2>/dev/null || true; }

if [ "${1:-}" = "--uninstall" ]; then
  rm -f "$ENTRY"
  refresh
  echo "Removed Learn Anything from the app menu."
  echo "Its window profile is kept in ${XDG_DATA_HOME:-$HOME/.local/share}/learnanything (delete it to reset)."
  exit 0
fi

if [ "$(uname -s)" != "Linux" ]; then
  echo "The app-menu installer is for Linux. On macOS or Windows, start the server with"
  echo "npm run dev, then in Chrome use  ⋮ → Cast, save, and share → Install page as app."
  exit 1
fi

chmod +x "$APP_DIR/scripts/app.sh"
mkdir -p "$APPS_DIR"
cat >"$ENTRY" <<EOF
[Desktop Entry]
Type=Application
Name=Learn Anything
GenericName=Personal Tutor
Comment=A local, fact-checked tutor that runs on your Claude Code login
Exec="${APP_DIR}/scripts/app.sh"
Icon=${APP_DIR}/client/public/icon.svg
Terminal=false
Categories=Education;
Keywords=learn;tutor;study;quiz;claude;
StartupNotify=true
StartupWMClass=LearnAnything
EOF
refresh
echo "Learn Anything is in your app menu. It opens in its own window and starts the server for you."
