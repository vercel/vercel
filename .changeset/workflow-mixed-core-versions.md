---
'@vercel-internals/cli-builder-integration': patch
---

Fail `vercel build` when the build output bundles more than one version of the Workflow SDK runtime (`@workflow/core`), which makes Workflow runs fail with `CORRUPTED_EVENT_LOG`. Set `WORKFLOW_ALLOW_MIXED_CORE_VERSIONS=1` to downgrade the error to a warning.
