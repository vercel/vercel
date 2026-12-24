# @vercel-internals/local-schedules

## 0.1.2

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

## 0.1.1

### Patch Changes

- 6f49cda: `vercel dev` schedules without jitter are delayed by a default one-minute jitter (0 to 60 seconds), and every jitter delay now spans the whole jitter window. The hosted dispatcher leaves out the window's last 10 seconds so it doesn't deliver late, which can't happen locally. Whether a pending occurrence fires, and with which definition, is now decided when its delay ends rather than at its nominal time: disabling a schedule during the delay drops the occurrence, and an update delivers it with the new target and payload.

## 0.1.0

### Minor Changes

- 7d32045: Align `vercel dev` Schedules with the deployed service. Function and path dispatches now send the `ce-vssexpression` header that `@vercel/schedules` requires, and Queue messages include `expression`. Path targets also receive the legacy Cron Job headers and `authorization: Bearer <CRON_SECRET>`, and are requested through `vercel dev`'s own routing, so they work in projects without a framework dev command. Local schedules now follow the hosted API: names start with a letter or number, single-fire times use minute precision, static schedules can only be enabled or disabled, a single-fire schedule can't be changed once its time arrives, `vercel schedules enable --until` and `--for` work with `--local`, payloads are limited to 8 KiB, and cron occurrences missed during sleep are skipped once the next one is due.

## 0.0.4

### Patch Changes

- 882c16f: fix delivery type narrowing in the schedule broker test.

## 0.0.3

### Patch Changes

- ce781dc: Match hosted schedule and execution IDs in local development. Generate ULID-based schedule IDs and deterministic execution IDs from the schedule ID and nominal timestamp, while continuing to dispatch repeated manual invocations at the same millisecond.

## 0.0.2

### Patch Changes

- c7a92e3: Run authored and builder-native static schedules in local development. Validate complete snapshots before publishing function and queue registrations and preserve the last valid snapshot on invalid reloads. Static definitions reject `payload`; function callbacks receive only schedule metadata through bodyless events using `ce-id` and `ce-vssscheduledat`. Queue deliveries include `executionId` and `scheduledAt` and retain API-managed payloads. Local schedules and management state are in memory and reset on a full dev-server restart.

  The combined authored and native schedule definitions form one full source snapshot. Changing any schedule definition reapplies all static definitions, as a deployment would, while preserving retained schedules' IDs, disabled state, and API-managed payloads. Unchanged source snapshots and unrelated code or environment reloads preserve API edits, deletions, and same-name dynamic replacements without revalidating core timing or ownership. A changed source snapshot that conflicts with a dynamic schedule is rejected without replacing the accepted registries.

## 0.0.1

### Patch Changes

- 57aeab5: Add an explicitly started, project-scoped local Schedules broker with timezone-aware timers and an isolated dispatch boundary.
- 62d909b: Match production schedule name and namespace validation by allowing leading periods, underscores, and hyphens. Preserve the 1-256 character limit and rejection of slashes. This parity fix accompanies local Schedules API hosting without changing scheduler behavior.
