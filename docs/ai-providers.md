# AI Providers

BLOCKMATE is completely independent of any single AI vendor or cloud subscription.

## 1. Ollama (Local, Free — Default)

Default endpoint: `http://localhost:11434`

```bash
# Install Ollama on Linux, then pull a lightweight tool-friendly model:
ollama pull qwen2.5:7b
# or for lower-RAM hardware:
ollama pull qwen2.5:3b
```

BLOCKMATE checks `/api/tags` to list installed models and `/api/show` to detect model capabilities.

## 2. OpenAI-Compatible APIs

Any provider implementing `/v1/chat/completions` works out of the box:
- OpenAI (`https://api.openai.com/v1`)
- OpenRouter (`https://openrouter.ai/api/v1`)
- Local llama.cpp server / vLLM / LM Studio (`http://localhost:1234/v1`)

API keys are stored encrypted in SQLite (`SecretVault`) and are never returned in API responses (`hasApiKey: true` is exposed instead).

## Adding a New Provider Client

Implement `AIProviderClient` from `@blockmate/ai-core` (`testConnection`, `listModels`, `generate`) and register it in `AIProviderManager.reloadClients()` inside `packages/ai-providers/src/index.ts`.

## Failure Handling

If the active AI provider goes offline or times out, BLOCKMATE **never crashes** and **never silently switches to a paid provider**. It pauses LLM-dependent reasoning with exponential backoff and keeps deterministic fast-path commands (`stop`, `stay`, `follow me`, `status`, `remember this as home`, `go back to home`) running.
