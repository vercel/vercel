---
'@vercel/build-utils': minor
'@vercel-internals/builder-orchestration': patch
---

Add a `cpu` option (`standard`, `performance`, or `performance_xl`) to `functions` in `vercel.json` so a function can pick its Function CPU tier instead of a memory size.
