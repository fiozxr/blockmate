# BLOCKMATE — Phase 0 Technical Feasibility Report

## Environment Verified

- **Node.js**: v26.15.0 (minimum supported: Node.js >= 22.5.0 for built-in `node:sqlite`)
- **Package manager**: pnpm v12.31.0 (note: `blockExoticSubdeps: false` and `allowBuilds` configured in `pnpm-workspace.yaml` for `esbuild`, `raknet-native`, and `prismarine-xbox-services`)
- **Platform**: Linux x86_64
- **Native modules built**: `raknet-native@1.2.3` built cleanly

## Core Library Versions Inspected

| Library | Version | Role | License | Status |
| --- | --- | --- | --- | --- |
| `bedrock-protocol` | `3.62.0` | Bedrock client/server protocol, RakNet + NetherNet transports | MIT | Verified installed & inspected |
| `prismarine-auth` | `3.1.1` | Microsoft device code OAuth, XSTS, Bedrock token/chain | MIT | Verified installed & inspected |
| `nethernet` | `1.1.2` | NetherNet WebRTC transport & UDP 7551 LAN discovery (`werift` pure JS) | MIT | Verified installed & inspected |
| `minecraft-data` | `3.120.0` | Bedrock protocol version schemas (`1.16.201` – `1.26.70`) | MIT | Installed via `bedrock-protocol` |
| `node:sqlite` | built-in | Lightweight persistent storage (no native compilation) | Node.js | Verified in runtime |

## Key Technical Findings

### 1. Transport Evolution: RakNet vs NetherNet
- Modern Minecraft Bedrock supports both **RakNet** (legacy UDP port `19132`) and **NetherNet** (WebRTC-based transport with encrypted UDP LAN discovery on port `7551`).
- `bedrock-protocol@3.62.0` explicitly supports `transport: 'raknet' | 'nethernet'`, plus auto-detection via `ping()`.
- `nethernet@1.1.2` defaults to `werift` (a pure-JS WebRTC stack), requiring no native WebRTC binary.
- **Limitation**: Direct UDP broadcasts work on the same L2 subnet. Docker/WSL NAT, guest Wi-Fi client isolation, and corporate APs block broadcast packets; manual IP/port entry is always provided as a fallback.

### 2. Android-Hosted & LAN Worlds
- Some modern Android/mobile Bedrock worlds broadcast via NetherNet (`7551`) or Xbox Live multiplayer invites rather than legacy RakNet (`19132`).
- Worlds hosted only through Xbox Friends/PlayFab signalling require Xbox privacy settings permitting multiplayer and adding the bot's Xbox account as a friend on the host account.
- **No world migration required**: BLOCKMATE joins as a normal multiplayer player.

### 3. Microsoft / Xbox Authentication
- `prismarine-auth@3.1.1` uses the official **device code flow** (`https://microsoft.com/link`) with `Titles.MinecraftNintendoSwitch` by default for full title auth (required for child/family-managed accounts and servers that validate title auth).
- Supports `getXboxToken()`, `getMinecraftBedrockToken(ecPublicKey)`, and `getMinecraftBedrockServicesToken()`.
- **Important**: A Microsoft login alone does NOT guarantee multiplayer access. The bot's separate account must:
  - Have an Xbox profile created (Gamertag).
  - Have multiplayer privacy settings enabled (Xbox online safety settings).
  - Possess any entitlement/license required by the target server or Realm.
- Tokens are cached via a custom `CacheFactory` encrypted with **AES-256-GCM** in SQLite (`SecretVault`).

### 4. Pathfinding & World Blocks
- **Java Edition's `mineflayer-pathfinder` is NOT compatible with Bedrock.**
- BLOCKMATE implements a pure TypeScript 3D A* pathfinder over a `BlockLookup` abstraction populated from received Bedrock block updates (`update_block` packets).
- **Honest limitation**: Full Bedrock subchunk palette decoding (`level_chunk` / `subchunk`) is not yet enabled in the default adapter (`chunkBlockDecoding: false`). Navigation therefore operates in best-effort mode using observed `update_block` packets, movement feedback, and stuck detection until full chunk decoding is added in a future milestone.

### 5. Local AI & Performance
- Built-in `node:sqlite`, single Node.js backend process, event-driven perception, deterministic movement/tick loop (`player_auth_input` / `move_player`), and bounded LLM concurrency (`maxConcurrentRequests: 1` by default) keep CPU and RAM usage low on modest Linux hardware.
- Local Ollama inference performance depends on host CPU/GPU and selected model size.
