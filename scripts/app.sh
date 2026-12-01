#!/usr/bin/env bash
# Opens Learn Anything in its own window, like a desktop app.
#
# Starts the server if it isn't running, opens the app in a dedicated Chrome
# window (no tabs, no address bar), and stops the server again when the last
# window closes, but only if this script was the one that started it.
#
# Installed into the app menu by scripts/install-desktop.sh (npm run app:install).
set -u

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${LEARN_PORT:-5317}"
URL="http://127.0.0.1:${PORT}/"
ICON="${APP_DIR}/client/public/icon.svg"
PROFILE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/learnanything/chrome-profile"
LOG_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/learnanything"
LOG="${LOG_DIR}/server.log"
WM_CLASS="LearnAnything"   # matches StartupWMClass in the menu entry

mkdir -p "$LOG_DIR"

fail() {
  notify-send -i "$ICON" "Learn Anything couldn't start" "$1" 2>/dev/null \
    || zenity --error --title="Learn Anything" --text="$1" 2>/dev/null \
    || echo "Learn Anything: $1" >&2
  exit 1
}

up() { curl -s -o /dev/null --max-time 2 "$URL"; }

find_browser() {
  [ -n "${LEARN_CHROME:-}" ] && { echo "$LEARN_CHROME"; return; }
  local b
  for b in google-chrome google-chrome-stable chromium chromium-browser brave-browser microsoft-edge; do
    command -v "$b" && return
  done
}

find_node() {
  local want; want="$(cat "$APP_DIR/.nvmrc" 2>/dev/null || echo 20)"
  # Menu launches don't load ~/.bashrc, so ask nvm directly for the project's version.
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    # shellcheck disable=SC1091
    . "$NVM_DIR/nvm.sh" --no-use
    local n; n="$(nvm which "$want" 2>/dev/null)"
    [ -x "$n" ] && { echo "$n"; return; }
  fi
  command -v node
}

browser="$(find_browser)"
[ -n "$browser" ] || fail "No Chrome, Chromium, Brave or Edge found. Set LEARN_CHROME to your browser's path."

started_pid=""
if ! up; then
  node_bin="$(find_node)"
  [ -n "$node_bin" ] || fail "Node 20+ not found. Install it (nvm install 20) and try again."
  export PATH="$(dirname "$node_bin"):$HOME/.local/bin:$PATH"
  (cd "$APP_DIR" && node scripts/check-node.cjs) >>"$LOG" 2>&1 || fail "Learn Anything needs Node 20+. Details in $LOG"

  echo "=== $(date '+%F %T') starting server ===" >>"$LOG"
  # setsid: own process group, so the whole server tree can be stopped together.
  (cd "$APP_DIR" && exec setsid node_modules/.bin/tsx server/index.ts) >>"$LOG" 2>&1 &
  started_pid=$!

  for _ in $(seq 1 120); do
    up && break
    kill -0 "$started_pid" 2>/dev/null || fail "The server stopped during startup. Details in $LOG"
    sleep 0.25
  done
  up || { kill -TERM -- "-$started_pid" 2>/dev/null; fail "The server didn't answer within 30 s. Details in $LOG"; }
fi

# A dedicated profile makes this a separate app: its own window and taskbar entry.
"$browser" \
  --user-data-dir="$PROFILE_DIR" \
  --class="$WM_CLASS" \
  --app="$URL" \
  --no-first-run \
  --no-default-browser-check \
  >>"$LOG" 2>&1

if [ -n "$started_pid" ]; then
  # If an app window was already open, the browser hands off and returns at once:
  # keep the server up until the last window of this profile is closed.
  while pgrep -f -- "--user-data-dir=$PROFILE_DIR" >/dev/null; do sleep 2; done
  echo "=== $(date '+%F %T') window closed, stopping server ===" >>"$LOG"
  kill -TERM -- "-$started_pid" 2>/dev/null
fi
