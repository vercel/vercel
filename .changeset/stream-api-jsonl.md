---
'@vercel-internals/cli-core': patch
---

Stream JSON Lines and NDJSON output from `vercel api` so large exports can exceed the Node.js string size limit.
