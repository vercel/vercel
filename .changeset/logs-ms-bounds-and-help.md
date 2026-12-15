---
'@vercel-internals/cli-core': patch
---

Preserve millisecond precision for `--since` and `--until` across all `vercel logs` data sources (`runtime`, `requests`, and `function-invocations`), show `.SSS` in the window context when explicit fractional millisecond bounds are used, and clarify `[since, until)` bounds, per-request runtime log caps, and free-text colon escaping for `--query` in help.
