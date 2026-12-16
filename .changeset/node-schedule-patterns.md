---
'@vercel-internals/cli-core': patch
'@vercel-internals/cli-builder-integration': patch
'@vercel-internals/runtimes': patch
'@vercel/backends': patch
'@vercel/build-utils': patch
---

Let a JavaScript or TypeScript schedule `entrypoint` be a pattern of files relative to its `root`, such as `"jobs": { "root": "jobs", "entrypoint": "*.ts" }`. Each matched file declares one schedule, named `<service>.<file name>` or `<service>.<config.name>`, and a pattern that matches no files fails the build. Schedules with the same `maxDuration` and `regions` share a function named after them, as for Python schedules: `schedules`, `schedules-fra1` or `schedules-15m`. A function loads each file at its schedule's first firing, so a file that fails to load fails only its own firings.
