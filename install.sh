#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${CEREBRA_REPO_URL:-https://github.com/Nikita-Guzenko/cerebra.git}"
INSTALL_DIR="${CEREBRA_DIR:-$HOME/.cerebra}"
PORT="${PORT:-7317}"

printf "\n  Cerebra — Web-First AI Workspace & Voice Command Center\n\n"

# 1. Ensure git is available
if ! command -v git >/dev/null 2>&1; then
  echo "Error: git is required. Please install git and re-run." >&2
  exit 1
fi

# 2. Ensure bun is installed
if ! command -v bun >/dev/null 2>&1; then
  if [ -x "$HOME/.bun/bin/bun" ]; then
    export PATH="$HOME/.bun/bin:$PATH"
  else
    echo "Installing Bun runtime..."
    curl -fsSL https://bun.sh/install | bash
    export PATH="$HOME/.bun/bin:$PATH"
  fi
fi

echo "Using Bun $(bun --version)"

# 3. Clone or update Cerebra
if [ -d "$INSTALL_DIR/.git" ]; then
  echo "Updating existing Cerebra checkout in $INSTALL_DIR..."
  git -C "$INSTALL_DIR" pull --ff-only
else
  echo "Cloning Cerebra into $INSTALL_DIR..."
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi

# 4. Install dependencies & build production bundle
cd "$INSTALL_DIR"
echo "Installing dependencies..."
bun install --frozen-lockfile || bun install

echo "Building production web UI..."
bun run build

printf "\nCerebra installed successfully in %s\n\n" "$INSTALL_DIR"
printf "Start Cerebra now:\n"
printf "  cd %s && PORT=%s bun run server\n\n" "$INSTALL_DIR" "$PORT"
printf "Then open http://127.0.0.1:%s in your browser and click the Call button\n" "$PORT"
printf "to launch the 1-click ElevenLabs Voice Agent Setup Wizard.\n\n"
