---
'@vercel-internals/cli-core': patch
---

`vercel flags entities create` now sets up Flags when the project has no flags yet, instead of failing with `Settings not found (404)`.
