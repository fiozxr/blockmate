# BLOCKMATE

[![CI](https://github.com/fiozxr/blockmate/actions/workflows/ci.yml/badge.svg)](https://github.com/fiozxr/blockmate/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)
[![Landing Page](https://img.shields.io/badge/Website-fiozxr.github.io%2Fblockmate-059669)](https://fiozxr.github.io/blockmate/)

Free, open-source, autonomous AI companion for **Minecraft Bedrock Edition**.

🌐 **Landing Page**: [https://fiozxr.github.io/blockmate/](https://fiozxr.github.io/blockmate/) (also served locally at `http://127.0.0.1:4780/landing`)  
📦 **Repository**: [https://github.com/fiozxr/blockmate](https://github.com/fiozxr/blockmate)  
✉️ **Maintainer**: [@fiozxr](https://github.com/fiozxr) · [fiozurrahman@gmail.com](mailto:fiozurrahman@gmail.com)

BLOCKMATE runs as an independent headless Node.js/TypeScript companion player that connects to your existing Bedrock multiplayer world using its own separate Microsoft/Xbox account, communicates in natural language, remembers important locations and projects, and executes deterministic Minecraft skills — with **zero mandatory cloud subscriptions**.

> **Status & Honesty Notice**: BLOCKMATE is an active open-source build (v0.1.0). Core infrastructure, Microsoft/Xbox device-code authentication, dual-transport LAN discovery (RakNet UDP 19132 + NetherNet UDP 7551), `bedrock-protocol` client adapter, Ollama & OpenAI-compatible AI provider abstraction, SQLite persistent memory, 3D A* pathfinder abstraction, strict skill registry, localhost REST/WebSocket backend, and React dashboard are implemented and tested. Full Bedrock subchunk palette decoding, server-validated `ItemStackRequest` crafting, and automated multi-block blueprint building are **not yet implemented** and are explicitly labeled `unsupported` so the AI never fakes them.

## Features

- **Separate Microsoft / Xbox Identity**: Official device-code flow (`https://microsoft.com/link`) via `prismarine-auth@3.1.1`. Never asks for passwords, never logs tokens, and caches credentials with AES-256-GCM encryption (`SecretVault`).
- **Real LAN Discovery & Manual Connect**:
  - RakNet UDP broadcast (`19132`) across active IPv4 interfaces with latency measurement and deduplication.
  - NetherNet UDP (`7551`) discovery probe via `nethernet@1.1.2`.
  - Manual IP/port entry, transport selector (`auto` / `raknet` / `nethernet`), ping probe, and connection history.
- **Explicit Connection State Machine**: `DISCONNECTED → SERVER_SELECTED → AUTHENTICATING → CONNECTING → SPAWNING → INITIALIZING → CONNECTED` (plus `RECONNECTING` / `FAILED`). Only reports `CONNECTED` after real spawn confirmation.
- **Provider-Independent AI**:
  - **Ollama** (default: `http://localhost:11434`, local inference, streaming, model capability detection).
  - **OpenAI-compatible APIs** (OpenAI, OpenRouter, vLLM, llama.cpp, LM Studio — encrypted API keys at rest).
  - Bounded concurrency, token budgeting, exponential backoff, and graceful degradation without crashing the bot.
- **Performance-First Architecture**:
  - Zero LLM calls for movement ticks (`player_auth_input` / `move_player`), fast deterministic intent routing (`stop`, `stay`, `follow me`, `status`, `remember this as home`, `go back to home`), and event-driven perception.
  - Uses Node.js built-in `node:sqlite` (zero native compilation, tiny RAM footprint).
- **Persistent SQLite Memory**: `user`, `world` (named coordinates), `project`, and `episodic` memories with retention pruning.
- **Modern Dark/Light Dashboard**: Overview, World Connection, Companion Chat, AI Providers, Memory, Skills Registry, Live Logs (with secret redaction & JSON export), and Settings.
- **Security by Default**: Bound strictly to `127.0.0.1`, WebSocket origin validation, optional `BLOCKMATE_API_TOKEN`, strict Zod skill parameter validation, and zero arbitrary shell/code execution.

## Requirements

- **Node.js** `>= 22.5.0` (tested on `v26.15.0`)
- **pnpm** `>= 9.0.0` (tested on `v12.31.0`)
- **Linux** (primary target), macOS, or Windows where Node.js + `raknet-native` build cleanly.
- Optional: **Ollama** installed locally for free local AI inference.

## Easy Quick Start (One Command!)

> **New here?** Read the complete beginner walkthrough: **[docs/getting-started.md](docs/getting-started.md)** — covers installing, creating the bot's separate Xbox account, enabling LAN/Multiplayer on Windows/Android/iOS/BDS, joining your world, and talking to the bot.

```bash
git clone https://github.com/fiozxr/blockmate.git
cd blockmate

# Linux / macOS (auto-setup, doctor check, builds, opens browser):
./start.sh

# Windows: double-click start.bat (or run it in CMD/PowerShell)
```

Or run manually with `pnpm`:

```bash
pnpm bootstrap # creates .env, installs deps, builds, and runs environment check
pnpm start     # starts BLOCKMATE at http://127.0.0.1:4780
```

Run a diagnostic check anytime:

```bash
pnpm check     # checks Node.js, node:sqlite, pnpm, builds, Ollama, and LAN IPv4
```

### Get the Bot Into Your Minecraft Bedrock World (5 Steps)

1. **Launch BLOCKMATE** (`./start.sh` or `start.bat`) → opens **`http://127.0.0.1:4780`**.
2. **Sign in the bot's separate Microsoft/Xbox account** on **Overview** → click **Sign in with Microsoft**, open `https://microsoft.com/link`, enter the code. *(Make sure it has an Xbox Gamertag and multiplayer set to **Allow** at `https://account.xbox.com/settings`.)*
3. *(Optional)* **Configure AI** on **AI Providers** — use free local **Ollama** (`ollama pull qwen2.5:7b`) or any OpenAI-compatible API.
4. **Open your Minecraft Bedrock world** → **Settings → Multiplayer** → turn ON **Multiplayer Game** and **Visible to LAN Players** *(stay on the same non-guest Wi-Fi; for Bedrock Dedicated Server use its IP & port `19132`)*.
5. **Connect** on **World Connection** → click **Rescan LAN** (or enter the host IP & port `19132` manually) → click **Connect**. Once the badge shows **`CONNECTED`**, the bot has spawned! Say **`"Hey, follow me!"`** in game chat or the **Companion** tab.

For development with hot-reload:

```bash
pnpm dev
```

## Verification & Testing

```bash
pnpm typecheck   # Strict TypeScript build across all 17 packages + backend
pnpm test        # Unit, RakNet UDP protocol, AI provider/agent, and backend WS tests
```

## Documentation

- **[Complete End-User Getting Started Guide](docs/getting-started.md)** ← *Start here!*
- [Phase 0 Feasibility Report](docs/feasibility.md)
- [Architecture](docs/architecture.md)
- [Authentication & Account Requirements](docs/authentication.md)
- [Networking & LAN Discovery Limitations](docs/networking.md)
- [AI Providers (Ollama & OpenAI-Compatible)](docs/ai-providers.md)
- [Skills & Extension Guide](docs/skills.md)
- [Troubleshooting](docs/troubleshooting.md)

## Known Limitations

- **Live Bedrock World Testing**: Automated tests verify RakNet UDP loopback discovery, mock Ollama/OpenAI HTTP inference, backend REST/WebSocket flows, pathfinding, and skill validation. Real-world gameplay testing requires a live Bedrock Dedicated Server or LAN world and a separate Microsoft/Xbox account with multiplayer privacy enabled.
- **Android / NetherNet Worlds**: Mobile-hosted worlds using Xbox Friends/PlayFab signalling require the host to add the bot account as a friend and allow multiplayer joins; ordinary UDP broadcasts may not reach across isolated Wi-Fi/NAT subnets.
- **Subchunk Decoding & Crafting**: Full Bedrock subchunk palette decoding (`level_chunk`), `ItemStackRequest` crafting, villager trading, and blueprint construction are marked `unsupported` until implemented.

## Community & Contact

- **Landing Page**: https://fiozxr.github.io/blockmate/
- **Issues / Bugs**: https://github.com/fiozxr/blockmate/issues
- **Discussions**: https://github.com/fiozxr/blockmate/discussions
- **Contributing**: [CONTRIBUTING.md](CONTRIBUTING.md)
- **Security**: [SECURITY.md](SECURITY.md)
- **Email**: [fiozurrahman@gmail.com](mailto:fiozurrahman@gmail.com)

## License

[MIT](LICENSE)
