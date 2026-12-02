---
'@vercel/cli-auth': minor
'vercel': patch
---

Prevent concurrent or long-running CLI processes (such as `vercel dev`) from wiping newer saved credentials during token refresh by serializing refreshes with a lockfile, reloading fresh credentials from storage before refreshing, only clearing credentials when the stored token matches the failed one, and preserving credentials on transient token endpoint errors.
