# PrivateLink

`vercel networking privatelink` manages interface endpoints for project-scoped
Advanced Networking and dedicated Secure Compute networks. Existing networking
configuration, permissions, plan eligibility, and feature gates are prerequisites.
The CLI does not enable networking, upgrade a plan, deploy a project, or mutate AWS
directly.

## Select a parent and discover the receiving account

Use a project name or ID with `--project`, or a complete dedicated network ID with
`--network`. The selectors are mutually exclusive. With neither, the CLI uses the
existing linked project or `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`. It never links or
creates a project as a side effect; an unlinked directory fails with `not_linked` and
suggests `--project` or `vercel link`. Finding the project reads only declarative
config (`vercel.json`, `vercel.toml`) and never runs a checkout's `vercel.js` or
`vercel.ts`, as `vercel pull` does. Global `--scope <TEAM>` pins the team, and a
`--scope` that names a different team than `VERCEL_ORG_ID`, or `--project` that
names a different project than `VERCEL_PROJECT_ID`, fails with `conflict`.
Without an explicit team (`--scope`, `VERCEL_ORG_ID`, or an app token's team), a
project resolved through the directory's link uses the link's team, like other
project commands. A project that isn't in an explicitly selected team fails with
`project_not_found` for that team; a linked project or app token that names a
different team than the explicit one fails with `scope_not_accessible`. PrivateLink requires a team: a personal account, including a
user ID in `VERCEL_ORG_ID`, fails with `missing_scope`.
With an explicit `--network` and no explicit team, environment team, or app-token
team binding, the linked directory's team takes precedence over the saved team,
matching `vercel whoami`. The link supplies only team context: the CLI neither
resolves the linked project nor infers a network from it.

```sh
vercel networking privatelink context --project acme-web --json
vercel networking privatelink context --network my-complete-network-id --json
```

Context reports the receiving AWS account, AWS/Vercel regions, and the principal
for the selected team and AWS account before an endpoint exists. Project metadata
matches the project's configuration links; dedicated network metadata identifies
that network. Missing metadata is `null`, not a provisioning or eligibility claim.
This discovery may require additional permissions; endpoint operations do not
perform its extra reads. The AWS service owner must configure service access and
any required connection approval or private DNS verification.

Human project context labels the project name and Advanced Networking state and
hides shared-network IDs and template versions. Compatibility reports whether a
region's shared-network template supports PrivateLink; it does not establish full
creation eligibility. Incompatible regions explain that their older Advanced
Networking configuration requires an update. Follow the dashboard's Update Regions
flow under Settings > Networking > Advanced Networking > AWS PrivateLink, add the
new Static IPs to your allowlist, then redeploy. JSON includes the same explanation
and recovery in each region's `compatibilityReason`, or `null` for compatible or
unknown regions. Dedicated network context and endpoint inspection label the
network identity as Network ID.

## Manage endpoints

```sh
vercel networking privatelink create payments --project acme-web --region iad1 --aws-service-name com.amazonaws.us-east-1.s3 --json
vercel networking privatelink create payments --network my-complete-network-id --aws-service-name com.amazonaws.us-east-1.s3 --no-wait --json
vercel networking privatelink list --project acme-web --json
vercel networking privatelink inspect ple_full_endpoint_id --project acme-web --wait --timeout 5m --json
vercel networking privatelink update ple_full_endpoint_id --project acme-web --name payments-api --json
vercel networking privatelink update ple_full_endpoint_id --project acme-web --private-dns --confirm-name ple_full_endpoint_id --json
vercel networking privatelink update ple_full_endpoint_id --project acme-web --no-private-dns --confirm-name ple_full_endpoint_id --json
vercel networking privatelink delete ple_full_endpoint_id --project acme-web --confirm-name ple_full_endpoint_id --json
```

Use exact endpoint IDs. Names contain 1–255 Unicode characters; AWS-owned Interface
services are supported. Project creation requires an explicit Vercel region;
network creation inherits its network's region and rejects `--region`. Service
regions can differ from Vercel regions. Private DNS defaults to false. Updates
change only supplied name/DNS fields; service, region, parent, and kind are immutable.

Renames and creation need no confirmation. An additional endpoint adds usage on
the plan the team already has, so under the CLI guidelines' usage-on-the-current-plan
rule `create` takes no `--yes` and shows no charge warning. Private DNS
changes and deletion are destructive (`consequence: 'destructive'`) and use the
CLI's shared approval: a terminal previews the endpoint, team, and effects and asks
`(y/N)`; without one, approve with `--confirm-name <ENDPOINT>`, the full endpoint
ID. Agents can't approve with `--yes`: without the approval they stop with
`confirmation_required` (exit 2, nothing sent) and the approved command in `next`.
For everyone else `--yes` still approves those changes, with a `deprecated`
warning; it has no effect where nothing needs approval. Approval
never supplies missing data. Prompts follow the CLI's shared rules: JSON, CI, and a
missing stdin or stderr TTY prohibit them. A stdout pipe alone does not supply
consent or select JSON. Use the standard presence options, including
`--no-private-dns` and `--no-wait`. Network endpoint deletion affects all projects
using the network and does not delete AWS service data; the approval preview says
so.

## Acceptance and waiting

Create and delete wait by default, like other CLI mutations: create until the
endpoint is available or awaits AWS service-owner acceptance (`pending-acceptance`,
a valid interface state that the service owner resolves), delete until Vercel
record removal; an endpoint that reaches `failed` while deleting fails with
`api_error`. Waiting polls every five seconds for at most `--timeout <DURATION>`
(default `5m`, at most 24 days; a unit is required, such as `30s`). `--no-wait` returns after API
acceptance with `outcome: "accepted"`; `--timeout` with `--no-wait` is a usage
error. `inspect --wait` waits for availability, including through pending
acceptance, and its `--timeout` requires `--wait`. Failed/rejected provisioning, timeout, incomplete requested DNS,
and uncertain mutation outcomes exit 1. Cancellation exits 130 and stops local
waiting; remote work may continue. Other terminating signals retain their signal
exit codes. Ordinary reads use the existing CLI client's retry behavior. Wait
polls use the existing signal, no-retry, and immediate rate-limit error options so
internal retry delays cannot extend a polling deadline. A failed poll returns an
error with the last known endpoint, HTTP status when available, and pinned recovery.
Observation failures use `data.phase: "observation"`; access and not-found errors
retain their classifications and contextual recovery. After accepted creation or
deletion, the message distinguishes failed observation from the accepted mutation.
Deletion remains unconfirmed if parent access cannot be verified. Authentication
and target resolution use the same behavior as other CLI commands. Mutations are
never automatically retried or rolled back. Each mutation request times out after
30 seconds; a timed-out request is `unknown_outcome`, since it may have been
applied. Human waits show status changes and
known AWS approval blockers; JSON waits emit only the final result or error.

Rejected credentials (an invalid or missing token) retain `login_required` recovery
even when wrapped during a mutation or wait; other HTTP 401 failures use
`not_authorized`, as elsewhere in the CLI. JSON sets `userActionRequired: true`; recovery starts with
`vercel login`, followed by pinned inspection when endpoint evidence is available.
Accepted mutations retain their endpoint state and post-effect `error` status;
authentication recovery never retries the mutation.

HTTP 429 failures use `rate_limited`. Positive API retry delays are reported as the
shared top-level `retryAfterMs`. Human errors show the delay in whole seconds,
rounded up. Missing or invalid delays do not invent a wait time.
Failed observations keep their endpoint evidence and `retryable: false`; the
delay does not authorize repeating the originating mutation. A 5xx after a mutation
is sent is `unknown_outcome`, except the API's documented `503
service_unavailable` (another endpoint change holds the lock, so nothing was
applied), which is `api_error` with `retryable: true`. A failed read keeps the
shared `api_error` classification. All retain any known retry delay.

Mutations the API rejects before changing anything report `data.remote: "none"`
with CLI-written copy; the API's message stays in the `API detail` row and
`data.remoteMessage`. An endpoint that already exists for the same AWS service (in
the same region, or on the same network), private DNS that conflicts with another
endpoint or hosted zone, an endpoint status or network that doesn't allow the
change, and a network that changed concurrently are `conflict`. Other `400`
rejections are `Couldn't <verb> <object>. The API rejected the request.`
(`api_error`), or a specific cause for availability zones the AWS service
doesn't cover.

A waited create reports `created` once the endpoint is available with the requested
DNS result, or awaits service-owner acceptance.
An available endpoint without requested private DNS is preserved for inspection
and repair. `inspect --wait` observes actual state and does not claim to verify an
original DNS request absent from the API DTO. Deletion waiting verifies parent
access after the endpoint's 404; it confirms Vercel record removal, not physical
AWS cleanup.

New project deployments use changed interface private DNS configuration. Existing
deployments need a new deployment after DNS readiness. The CLI presents this manual
step for project interface DNS changes only; it does not deploy automatically.
Use the project's source directory and desired environment explicitly:

```text
vercel deploy <PROJECT_DIRECTORY> --project <RESOLVED_PROJECT_ID> --scope <RESOLVED_TEAM> --environment <ENVIRONMENT>
```

Creation that awaits acceptance recommends `inspect --wait` first. `create`
resolves the project or network before it prompts, so an unlinked directory fails
before any question. When the project comes from the linked directory rather than
`--project` or `VERCEL_PROJECT_ID`, `create` prints a `Project` row (`acme/acme-web`)
before sending the request. When `create` prompted for all three of its inputs, it
summarizes the answers (team, project,
name, service name, Vercel region, and private DNS) before sending the request,
and afterwards prints the equivalent command with placeholders under `Run this
again without prompts`. `inspect --wait` also presents the
manual deployment step once a project interface endpoint has available private DNS.
Project DNS updates that don't return an available endpoint with the requested DNS
(for example `creating`, `provisioning`, `pending-acceptance`, or `rejected`)
recommend inspection first and retain the manual deployment step, conditional on
confirming endpoint availability. Renames, no-ops, and network changes do not get project deployment
guidance.

## Output and pagination

Human reads write their data to stdout. Human mutations write a bare endpoint ID
on noninteractive or piped stdout; receipts, prompts, and recovery go to stderr.
A finished mutation's receipt is `✓ Created`, `✓ Updated`, or `✓ Deleted` beside the
endpoint ID; an accepted or unchanged one has no `✓`. Errors start with the `✗`
headline. An unknown command names the word and suggests the closest command
(`Unknown command lst for vercel networking privatelink. Did you mean list?`).
Context and inspect output use labeled details, with separate sections for regions
and DNS entries. On a terminal, lists use a table when it fits or compact records
at narrower widths. Both layouts preserve the full Endpoint ID, Name, Region,
Status, and Service Name. Endpoint inspection and mutation previews use the same
Service Name label. Redirected lists use tab-separated values with those same
headers and field order; a tab inside a value is written as `\t`, an empty value as
`-`, and a value starting with `=`, `+`, `-`, or `@`, also after leading double
quotes, gets a leading `'` so
spreadsheets don't evaluate it as a formula. Requests made by these commands
are redacted in `--debug` output, because their URLs name the team, project,
network, and endpoint. An empty list on a terminal prints only the empty state on stderr, which names the
team and parent (`No PrivateLink endpoints in acme/acme-web.`, or `on network <ID>
in acme`) and, on the first page, the `create` command with placeholders.
JSON successes emit one document on stdout, indented on a terminal. Errors handled by the command leave
stdout empty and emit one error document on stderr (`status`, `reason`, `message`,
`data`, `next`). Authentication, startup notices, and API notices follow the CLI's
shared behavior.
Usage errors (`invalid_arguments`, `missing_arguments`, `unknown_command`, and
`conflict` for `--scope` or `--project` against `VERCEL_ORG_ID` or
`VERCEL_PROJECT_ID`), a missing team
(`missing_scope`), and a missing approval (`confirmation_required`) exit 2. Other
failures exit 1: `not_linked`, `project_not_found`, `scope_not_accessible`,
`not_found`, `permission_denied`, `login_required`, `not_authorized`,
`rate_limited`, `conflict` from the API, `api_error`, `unknown_outcome`,
`timeout`, `provisioning_failed` (failed provisioning or a rejected connection),
and `incomplete_operation` (an available endpoint without requested private DNS).
`canceled` exits 130, or `128 + n` for signal `n`. Successful reads,
updates, no-ops, accepted mutations, and verified completions exit 0.

Human errors show labeled endpoint identity and status instead of a raw endpoint
object. Access and not-found errors identify the operation and resolved parent,
with recovery commands pinned to that team and parent. JSON errors identify the
endpoint by `data.endpoint.endpointId` and `status` only, leaving out DNS names
and AWS IDs that CI logs would otherwise keep: confirmed terminal states use `data.remote: "finished"`; uncertain
mutations and waits that time out are explicitly non-retryable.

JSON uses `{ "context": ... }`, `{ "endpoint": ... }`, or
`{ "endpoints": [], "pagination": { "next": null } }`. Mutations include `outcome`
and pinned `next` commands with `argv`. API names such as `endpointId`, `projectId`,
and `configurationId` are preserved. The CLI does not add a `kind` field when the
API omits it. Human output defers endpoint kind, and kind-specific fields such as a resource
configuration ARN, until the API supports them; JSON
preserves any fields explicitly returned by the API. Endpoints without a kind use
the current interface endpoint behavior internally. This release rejects mutation
of explicit non-interface records and has no `--kind` input.

List defaults to 20 records, capped at 100, newest `createdAt` first then endpoint
ID ascending. Use the returned opaque `--next` cursor with the same team/parent.
Requests above the cap include a `limit_clamped` warning in JSON or on human
stderr.
These are CLI presentation pages over the API's complete unpaginated array, not
bounded server pages. Help works offline through the standard human-readable
renderer, including when `--json` is supplied.
