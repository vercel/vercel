---
'@vercel/functions': minor
---

Add a `throwOnError` option to `getCache()` so `set`, `delete` and `expireTag` can reject with the underlying error instead of logging it and resolving. The default behavior is unchanged.
