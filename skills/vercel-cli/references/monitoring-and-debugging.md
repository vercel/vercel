# Monitoring & Debugging

## Diagnostic Ladder

1. Identify the project, scope, and time window from supplied context and deployment evidence.
2. Inspect the relevant deployment's status, source, target, timestamps, and aliases.
3. Query logs and metrics for the affected window; narrow by the observed error, route, or deployment.
4. If evidence is unavailable, distinguish permission, subscription, retention, and no-data cases. Use other available evidence without treating missing telemetry as healthy behavior.

For an incident with a supplied deployment URL, inspect that exact identity before deriving a project name. For broader regressions, compare nearby deployments with a meaningful good/bad boundary.

## Build Failures

Start with deployment metadata and build logs before exploring source control. Capture the install command, package manager, build command, monorepo scope, restored cache, and first fatal error. Fix the causal error before chasing incidental warnings.

If source is implicated, inspect the files named by the trace and relevant package, lockfile, or build configuration. Compare a nearby successful deployment's source and build inputs. Other branches passing does not by itself disprove a dependency, cache, or configuration explanation.

Separate the proven root cause, likely trigger, and remaining uncertainty. Validate a build hypothesis with the resulting deployment's final state rather than reporting success while it is still building.

## Build Performance and Machine Sizing

Inspect a successful deployment's build logs for current cores/memory, total duration, and slowest phases. An implausible `0ms` is missing telemetry, not an instant build. Recommend a larger machine only with evidence of CPU or memory pressure; otherwise address the dominant phase.

## Logs and Metrics

Choose the log source by the question. Runtime logs, the default, are application output: messages, errors, and stack traces from functions, middleware, and other producers. CDN requests (`logs requests`) are one record per request with status, method, cache result, and path; use them for traffic, status-code, and caching questions. They exclude background function executions. Function invocations (`logs function-invocations`) are one record per function invocation with status, method, duration, error code, and path type, and Active CPU and memory with `--json` (neither `requestId` nor `invocationId` identifies a record: one request can have several records, such as two ISR revalidations, and with Fluid compute several requests share an `invocationId`), and include background function executions such as ISR revalidations (`pathType:background_func`); use them for timeouts, slow or CPU-heavy invocations, and failed revalidations, which runtime logs may not show. Without Observability Plus, only a recent window is available; when a query starts too early, the error names the window. A `--next` cursor can stop working once its window is older than that; run the query again with a larger `--limit` instead. For one request, filter runtime logs by its request ID to see what it logged, and use its trace for timing.

Logs return a bounded result and exit. Set `--since` and `--until` to the affected window rather than relying on the short default. Filter with `--query` in the source's KQL-inspired syntax, and read that source's help for its fields and operators. Search runtime messages with unquoted words, grouping several words with `AND`, for example `json AND (parse OR (unexpected AND token))`; quotes work only in field values such as `requestId:"…"`, and quoted bare text is rejected. Older level, source, status-code, request-ID, and search options were removed; express them as query fields. Select a deployment with `--deployment`. Without a deployment or environment selector, logs cover every environment of the project, so scope explicitly when the question concerns production or one deployment. When the project isn't known, or the question spans projects, add `--all` to query every project in the team (`--scope <team>`, the linked project's team, or the default team) for any source: each row names its project, and `--json` records carry `projectId`. `--all` can't be combined with `--project` or `--deployment`. Only team-owned projects are supported.

In JSON Lines output, each record is under `data`, and a final `summary` reports the window searched, whether more records matched, and excluded intervals. Check `pagination.hasMore` and `excludedIntervals` before concluding that something did not happen: a full page or a coverage gap is not absence. To read further, pass the summary's `pagination.next` to `--next` instead of raising the limit or widening the window. The cursor keeps the original target, filter, and window; only the limit may change. Paging is best-effort at page boundaries, so do not present counts summed across pages as exact.

CDN request history beyond the plan's free window, and filters on fields that need Observability Plus or a Priority project, fail with an access error that names the requirement. Report that as an entitlement limit, not as missing traffic or an outage.

Discover metric IDs, dimensions, aggregations, and filter syntax from the installed schema/help. Copy their exact names instead of maintaining a parallel list or translating dimensions to a guessed naming convention. Schema discovery is team-scoped; project filtering belongs to the metric query.

For a ratio or comparison, such as an error rate, a cache hit rate, or several aggregations side by side, send one query with `vercel metrics --data` (JSON, or `-` for stdin) instead of joining separate queries: it takes several metrics with their own filters plus formulas over them, and `vercel metrics --help` documents the fields. The query replaces the metric argument and query options; `--since`, `--until`, `--project`, and `--all` fill only what it leaves out.

Use bounded windows and group counts for metrics. Aggregate trends, sampled details, and individual request traces support different conclusions; state the evidence behind a diagnosis.

## Preview Access

The CLI's authenticated preview request path handles Deployment Protection. Use it when the execution environment can reach deployment hosts instead of disabling protection or managing bypass secrets unnecessarily. A network or permission limitation is not evidence that the deployment is broken.
