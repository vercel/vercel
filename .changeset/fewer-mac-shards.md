---
---

Run the version PR's macOS CLI unit tests in 2 shards instead of 7, and its macOS CLI build integration tests in 1 job instead of one per file, so fewer jobs wait on the small shared macOS runner pool.
