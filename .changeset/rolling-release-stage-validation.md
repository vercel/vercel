---
'@vercel-internals/cli-core': patch
---

Fix rolling-release update to reject malformed stage percentages (e.g. "25oops", "99.9", "1e1") instead of silently truncating them, and preserve an explicit `enabled: false` passed via `--cfg` instead of forcing it to `true`.