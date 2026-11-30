#!/usr/bin/env bash
# My Tasks — one-shot installer for Linux and macOS.
#
#   curl -fsSL https://raw.githubusercontent.com/nhatcoi/my-tasks/main/install.sh | bash
#
# Options (env vars):
#   MY_TASKS_DIR=~/my-tasks     install location
#   MY_TASKS_PORT=3456          daemon port
#   MY_TASKS_BRANCH=main        git branch
#   MY_TASKS_NO_SERVICE=1       skip autostart service (systemd user unit / launchd agent)
set -euo pipefail

REPO="nhatcoi/my-tasks"
BRANCH="${MY_TASKS_BRANCH:-main}"
DIR="${MY_TASKS_DIR:-$HOME/my-tasks}"
PORT="${MY_TASKS_PORT:-3456}"
NODE_MAJOR=24

info() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }
has()  { command -v "$1" >/dev/null 2>&1; }

OS="$(uname -s)"
case "$OS" in
  Linux|Darwin) ;;
  *) die "Unsupported OS: $OS (Linux/macOS only; on Windows use WSL)." ;;
esac

# ---------- git ----------
has git || die "git not found. Install git first (apt install git / xcode-select --install)."

# ---------- Node.js >= 24 (needs built-in node:sqlite) ----------
node_ok() {
  has node || return 1
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  [ "$major" -ge "$NODE_MAJOR" ]
}

if ! node_ok; then
  info "Node.js $NODE_MAJOR+ not found — installing via nvm (user-level, no sudo)"
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ ! -s "$NVM_DIR/nvm.sh" ]; then
    curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
  fi
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh"
  nvm install "$NODE_MAJOR"
  nvm alias default "$NODE_MAJOR" >/dev/null
  nvm use "$NODE_MAJOR" >/dev/null
fi
node_ok || die "Node.js $NODE_MAJOR+ still not available."
info "Node $(node -v)"

# ---------- pnpm ----------
if ! has pnpm; then
  info "Installing pnpm"
  if has corepack && corepack enable pnpm 2>/dev/null && has pnpm; then
    :
  else
    npm install -g pnpm
  fi
fi
has pnpm || die "pnpm install failed."
info "pnpm $(pnpm -v)"

# ---------- fetch source ----------
if [ -d "$DIR/.git" ]; then
  info "Updating existing checkout in $DIR"
  git -C "$DIR" fetch --quiet origin "$BRANCH"
  git -C "$DIR" checkout --quiet "$BRANCH"
  git -C "$DIR" pull --ff-only --quiet origin "$BRANCH"
elif [ -e "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
  die "$DIR exists and is not a git checkout. Set MY_TASKS_DIR to another path."
else
  info "Cloning $REPO into $DIR"
  # Private repo: prefer gh (uses its stored auth), fall back to plain git.
  if has gh && gh auth status >/dev/null 2>&1; then
    gh repo clone "$REPO" "$DIR" -- --branch "$BRANCH" --quiet
  else
    git clone --quiet --branch "$BRANCH" "https://github.com/$REPO.git" "$DIR" \
      || die "Clone failed. Repo is private: run 'gh auth login' first, or set up a GitHub token/SSH key."
  fi
fi
cd "$DIR"

# ---------- config ----------
if [ ! -f .env ]; then
  info "Creating .env from .env.example"
  cp .env.example .env
  sed -i.bak "s/^PORT=.*/PORT=$PORT/" .env && rm -f .env.bak
else
  info "Keeping existing .env"
  PORT="$(grep -E '^PORT=' .env | cut -d= -f2 || true)"
  PORT="${PORT:-3456}"
fi

# ---------- build ----------
info "Installing dependencies"
pnpm install --frozen-lockfile
info "Building web UI, server and extension"
pnpm build

# ---------- autostart ----------
NODE_BIN="$(command -v node)"
START_CMD="$NODE_BIN --no-warnings $DIR/dist-server/server/index.js"

install_systemd() {
  local unit_dir="$HOME/.config/systemd/user"
  mkdir -p "$unit_dir"
  cat > "$unit_dir/my-tasks.service" <<EOF
[Unit]
Description=My Tasks daemon
After=network-online.target

[Service]
WorkingDirectory=$DIR
Environment=PATH=$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin
ExecStart=$START_CMD
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now my-tasks.service
  systemctl --user restart my-tasks.service
  info "systemd user service 'my-tasks' enabled (logs: journalctl --user -u my-tasks -f)"
}

install_launchd() {
  local plist="$HOME/Library/LaunchAgents/com.my-tasks.daemon.plist"
  mkdir -p "$(dirname "$plist")" "$DIR/data"
  cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.my-tasks.daemon</string>
  <key>ProgramArguments</key><array>
    <string>$NODE_BIN</string><string>--no-warnings</string>
    <string>$DIR/dist-server/server/index.js</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$(dirname "$NODE_BIN"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$DIR/data/daemon.log</string>
  <key>StandardErrorPath</key><string>$DIR/data/daemon.log</string>
</dict></plist>
EOF
  launchctl unload "$plist" 2>/dev/null || true
  launchctl load "$plist"
  info "launchd agent loaded (logs: $DIR/data/daemon.log)"
}

SERVICE=0
if [ "${MY_TASKS_NO_SERVICE:-0}" != "1" ]; then
  if [ "$OS" = "Linux" ] && has systemctl && systemctl --user show-environment >/dev/null 2>&1; then
    install_systemd && SERVICE=1
  elif [ "$OS" = "Darwin" ]; then
    install_launchd && SERVICE=1
  else
    warn "No systemd user session found — skipping autostart."
  fi
fi

# ---------- done ----------
cat <<EOF

$(printf '\033[1;32m')My Tasks installed in $DIR$(printf '\033[0m')

  Web UI / API : http://127.0.0.1:$PORT
  MCP endpoint : http://127.0.0.1:$PORT/mcp
EOF
[ "$SERVICE" = 1 ] || echo "  Start daemon : cd $DIR && pnpm start"
cat <<EOF

Next steps:
  1. Add API keys / Telegram / Notion tokens in $DIR/.env (or via Web UI Settings).
  2. Browser extension: open chrome://extensions or edge://extensions → Developer mode
     → Load unpacked → $DIR/dist-extension
  3. Connect agent: claude mcp add --transport http my-tasks http://127.0.0.1:$PORT/mcp
EOF
