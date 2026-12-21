---
'@vercel/oidc': patch
---

Lazily load `token-util` inside `getVercelToken` so importing `@vercel/oidc` does not eagerly require `@vercel/cli-exec` and `@vercel/cli-config` on startup.
