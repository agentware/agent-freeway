# AGENTS.md

This repository is the source of truth for agent-freeway.

Rules:
- Never push directly to `main`.
- Always work on a branch named `dev/YYYYMMDD-HHMMSS-short-description` or `codex/YYYYMMDD-HHMMSS-short-description`.
- Before pushing, run `npm ci` and `npm run verify:public-package`.
- Keep changes scoped to this repository unless the user explicitly asks for coordinated ticlawk app or API changes.

