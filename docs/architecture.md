# BLOCKMATE Architecture

BLOCKMATE is structured as a modular `pnpm` monorepo separating networking, authentication, AI inference, perception, planning, persistence, and UI.

```text
Natural Language (Dashboard / In-Game Chat)
   │
   ▼
Conversation Manager (@blockmate/conversation)
   ├── Fast Deterministic Intent Classifier (stop, stay, follow, status, remember)
   └── LLM Prompt Builder (compact world summary + memory + available skills)
   │
   ▼
AI Provider Manager (@blockmate/ai-providers / @blockmate/ai-core)
   ├── Ollama (/api/chat, /api/tags, /api/show)
   └── OpenAI-Compatible (/v1/chat/completions, /v1/models)
   │
   ▼
Task Scheduler & Goal Planner (@blockmate/planner)
   Priority: SAFETY (1) > SURVIVAL (2) > USER_INSTRUCTION (3) > PROJECT (4) > AUTONOMOUS (5)
   │
   ▼
Skill Registry (@blockmate/skills) — Zod validation, preconditions, timeouts, AbortSignal
   │
   ▼
Navigation (@blockmate/navigation) — Pure TS 3D A* over Bedrock BlockLookup
   │
   ▼
MinecraftAdapter Interface (@blockmate/minecraft)
   │
   ▼
BedrockClientAdapter (@blockmate/bedrock-protocol) — bedrock-protocol@3.62.0
   ├── RakNet transport (UDP 19132)
   └── NetherNet transport (WebRTC via werift, UDP 7551 LAN signalling)
```

## Workspace Packages

- `packages/shared-types`: Zod schemas, REST/WS contracts, domain types.
- `packages/logging`: Structured `LogHub` with automatic secret/token/JWT redaction.
- `packages/storage`: Native `node:sqlite` database wrapper with WAL mode and migrations.
- `packages/core`: `ConfigManager`, `SecretVault` (OS keychain + AES-256-GCM fallback), `BlockmateError`, typed event bus.
- `packages/authentication`: `prismarine-auth` device-code OAuth with encrypted `CacheFactory`.
- `packages/discovery`: RakNet UDP 19132 broadcast discovery + NetherNet UDP 7551 probe + manual ping.
- `packages/minecraft`: Transport-agnostic `MinecraftAdapter` interface and Bedrock helpers.
- `packages/bedrock-protocol`: Real `bedrock-protocol` wrapper with explicit connection state machine and 20 Hz tick loop.
- `packages/ai-core`: Provider interfaces, token budgeter, JSON extractor, bounded concurrency limiter.
- `packages/ai-providers`: Ollama & OpenAI-compatible HTTP/streaming clients + provider manager.
- `packages/memory`: SQLite persistent memory (`user`, `world`, `project`, `episodic`).
- `packages/perception`: Event-driven world state & bounded LRU block cache.
- `packages/navigation`: Pure TypeScript 3D A* pathfinder & stuck detector.
- `packages/skills`: Strictly validated skill registry with honest capability badges.
- `packages/planner`: Priority-preempting task scheduler with SQLite checkpointing.
- `packages/conversation`: Fast-path intent classifier & conversation history store.
- `packages/agent`: `CompanionAgent` orchestrator & survival monitor.
- `apps/backend`: Localhost Express REST + WebSocket server + static dashboard host.
- `apps/dashboard`: React + Vite + Tailwind CSS dashboard (8 views, dark/light themes).
