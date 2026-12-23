---
'@vercel-internals/cli-core': patch
---

Isolate Vercel cloud credentials in `vercel sandbox` when `VERCEL_SANDBOX_API_URL` targets a custom endpoint: skip cloud token introspection and avoid injecting `VERCEL_TOKEN`, saved login tokens, or DPoP auth headers, while leaving `VERCEL_SANDBOX_API_TOKEN` untouched and forwarding explicit root `--token` flags.
