---
'@vercel/functions': patch
---

Fix `getCache().expireTag()` not URL-encoding tags in the request query string, so tags containing `&`, `#`, `+` or `%` are expired correctly.
