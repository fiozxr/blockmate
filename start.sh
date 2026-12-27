#!/usr/bin/env bash
set -euo pipefail

# BLOCKMATE — One-Command Launcher (Linux / macOS)
cd "$(dirname "$0")"

echo ""
echo "  ╔══════════════════════════════════════════════╗"
echo "  ║   BLOCKMATE — Bedrock AI Companion Launcher  ║"
echo "  ╚══════════════════════════════════════════════╝"
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "  [ERROR] Node.js is not installed."
  echo "  Install Node.js LTS (>= 22.5) from https://nodejs.org/ and re-run ./start.sh"
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
NODE_MINOR=$(node -p "process.versions.node.split('.')[1]")
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 5 ]; }; then
  echo "  [ERROR] Node.js $(node -v) is too old. Please install Node.js >= 22.5 (LTS)."
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "  [SETUP] Installing pnpm globally..."
  npm install -g pnpm
fi

if [ ! -f ".env" ] && [ -f ".env.example" ]; then
  echo "  [SETUP] Creating .env from .env.example..."
  cp .env.example .env
fi

if [ ! -d "node_modules" ]; then
  echo "  [SETUP] Installing dependencies (first run may take 1-2 minutes)..."
  pnpm install
fi

if [ ! -f "apps/backend/dist/index.js" ] || [ ! -f "apps/dashboard/dist/index.html" ]; then
  echo "  [BUILD] Building packages, backend, and dashboard..."
  pnpm build
fi

node scripts/doctor.mjs || true

# Run the offline tool-calling & Bedrock packet harness on startup.
# Flags: --skip-harness (skip), --harness-live (probe saved AI provider too).
SKIP_HARNESS="${BLOCKMATE_SKIP_HARNESS:-0}"
HARNESS_LIVE=0
for arg in "$@"; do
  case "$arg" in
    --skip-harness) SKIP_HARNESS=1 ;;
    --harness-live) HARNESS_LIVE=1 ;;
  esac
done

if [ "$SKIP_HARNESS" != "1" ]; then
  if [ "$HARNESS_LIVE" = "1" ]; then
    echo "  [HARNESS] Running live AI provider tool-calling probe..."
    node scripts/harness.mjs --use-saved || echo "  [WARN] Live harness reported failures (continuing startup)."
  else
    echo "  [HARNESS] Running offline agent & Bedrock packet check..."
    node scripts/harness.mjs || echo "  [WARN] Harness reported failures (continuing startup)."
  fi
fi

URL="http://127.0.0.1:4780"
echo ""
echo "  → Opening BLOCKMATE dashboard at $URL"
echo "  → Press Ctrl+C anytime to stop safely."
echo ""

# Best-effort auto-open browser after backend binds
(
  sleep 2
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 || true
  elif command -v open >/dev/null 2>&1; then
    open "$URL" >/dev/null 2>&1 || true
  fi
) &

exec pnpm start
