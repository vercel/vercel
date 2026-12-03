---
'@vercel/node': patch
'@vercel/python': patch
---

Match Routing Middleware and proxy `matcher` paths case-insensitively, regardless of whether `vercel.json` defines `rewrites`, `redirects`, or `headers`.
