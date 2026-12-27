# Security Policy

## Reporting a Vulnerability

Please do **not** open public GitHub issues for security vulnerabilities (authentication leaks, token exposure, arbitrary execution, WebSocket bypass, etc.).

Email **fiozurrahman@gmail.com** with:
- A clear description of the vulnerability
- Steps to reproduce
- Impact assessment

## Security Design Defaults

- Backend and dashboard bind strictly to `127.0.0.1` by default.
- WebSocket connections validate origin headers.
- Optional `BLOCKMATE_API_TOKEN` protects local REST and WebSocket endpoints.
- Microsoft/Xbox tokens and API keys are encrypted at rest with AES-256-GCM (`SecretVault`) and redacted from logs.
- LLM outputs pass through strict Zod validation and `SkillRegistry`; no arbitrary shell execution is allowed.
