# Contributing to BLOCKMATE

Thank you for helping improve **BLOCKMATE**!

## Development Setup

```bash
git clone https://github.com/fiozxr/blockmate.git
cd blockmate
cp .env.example .env
pnpm install
pnpm typecheck
pnpm test
pnpm dev
```

## Guidelines

- Keep **networking** (`@blockmate/bedrock-protocol`, `@blockmate/discovery`), **AI**, **execution/skills**, and **UI** cleanly separated.
- **Never fake protocol support or actions.** Mark incomplete skills as `unsupported` and keep them hidden from the AI planner.
- **Never commit secrets**, tokens, `.env`, or SQLite databases.
- Add automated tests for any new skill, parser, provider, or backend route.
- Run `pnpm typecheck && pnpm build && pnpm test` before opening a PR.

## Contact

- Issues: https://github.com/fiozxr/blockmate/issues
- Discussions: https://github.com/fiozxr/blockmate/discussions
- Maintainer: fiozurrahman@gmail.com
