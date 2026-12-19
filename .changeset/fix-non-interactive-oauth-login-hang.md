---
'@vercel-internals/cli-core': patch
---

Fail fast instead of starting interactive device OAuth login when credentials are missing or expired in non-interactive mode (`--non-interactive`, `--yes`/`-y`, non-TTY stdin, or CI).
