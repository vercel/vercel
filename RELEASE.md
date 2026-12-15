# CLI and package releases

A frozen version PR is tested and reviewed. Merging it approves releasing its
exact head commit **H**. **Prepare Release** (a trusted main run) builds H
while the PR is in review, and the release workflow publishes those files after
merge. Nothing is built from current main.

The flow: run preparation, test the snapshot from npm (`npm i -g vercel@snapshot`)
while the PR is reviewed, then merge. Merging is the release: every package except
`vercel` goes to `latest`, `vercel` goes to `canary`, and once native acceptance
passes on that exact tarball it moves to `latest` automatically.

## Prepare and approve

1. Merge changesets into main, then start **Prepare Release**:

   ```sh
   gh workflow run version-packages.yml --ref main
   ```

2. Preparation snapshots main, versions packages, and creates or refreshes the
   draft PR on `manual-version-packages`. Other main merges leave it alone. The
   same run then builds H for release (see below) and reports **Release build
   ready** on H.
3. Once the PR appears (a few minutes after dispatch), approve its pending
   Actions runs, then mark it ready for review. Preparation pushes with
   `GITHUB_TOKEN`, so GitHub holds **Tests** and the other PR workflows for
   approval (`action_required`), and **Version candidate intent** (the **Frozen
   version candidate** check) doesn't run until a maintainer marks the PR ready.
   If **Tests** still hasn't started on H, close and reopen the PR.
4. When the preparation run succeeds, **Release (Automated)** publishes its snapshot
   to npm with the `snapshot` tag and runs native acceptance on it (see below).
   The result appears on the PR as the **Snapshot ready** status on H. Test it,
   for example `npm i -g vercel@snapshot`. Like **Release build ready**, it is
   informational, not a required check.
5. Wait for normal CI and **Release build ready**, review the version diff, and
   squash-merge the PR. The merge is the release (see below).

Do not use **Update branch** or push changes onto the candidate. Run preparation
again to include newer main changes; the new head needs new CI and review. A
refresh converts the PR back to draft, so repeat step 3 for the new head.

## Release build (before merge)

After creating the PR, Prepare Release builds H in the same run, in
parallel with PR CI and review. These jobs are read-only: no registry
credentials, release environment, or writes.

- **Build:** reuse the candidate package and binary workflows for H, without the
  shared Turborepo remote cache that PR jobs write to. All eight binaries build at
  once. Python distributions are built and wheel-tested. `vercel` (the launcher)
  and `@vercel/cli-support` (the JS CLI, its optional dependency on operating
  systems without a native binary) are both packed from the
  `internals/cli-core` build, at the same version (a fixed changeset group).
- **Sign:** macOS binaries are signed and notarized immediately after they are
  built, in jobs using the `code-signing` environment. Both Windows binaries are
  Authenticode-signed with Azure Artifact Signing in one x64 `sign-windows` job
  in that environment, via OIDC. It reads the `AZURE_CLIENT_ID`,
  `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` and `AZURE_SIGNING_PROFILE`
  environment variables (optionally `AZURE_SIGNING_ACCOUNT`, default
  `vercel-cli-signing`). That job only downloads, signs and uploads; it never
  checks out or runs code from H. An unprivileged `package-windows` job then
  verifies, smoke-tests and archives the signed binaries. Signing is required:
  if configuration, login or signing fails, or a signature isn't a valid,
  timestamped Authenticode signature from Vercel, Inc., the build fails and no
  Windows binary is archived. Snapshot binaries are signed and checked the same
  way. PR builds stay unsigned.
- **Assemble:** one Linux job combines all eight binaries, reuses the native npm
  stager, and packs native packages with scripts disabled. Built package tarballs
  are copied unchanged. The same job builds the drive mount helper packages
  (`@vercel/drives-mount-<os>-<cpu>`) at the version in
  `internals/cli-core/src/util/drives/mount-helper-release.ts`, with the Go
  version in `packages/drives-mount/go.mod`, and fails unless every binary
  matches the SHA-256 committed there, which stops the whole release. They are
  left out when that version is already on npm, and from snapshots.
- **Save:** final npm tarballs, Python distributions, binary assets/checksums, and
  release-note data are saved as `release-payloads-<H>-attempt-<n>` (30 days).
- **Check:** each binary is smoke-tested where it is built (musl in Alpine; macOS
  and Windows x64 again after signing). Credential-free native Builder checks then run
  `vercel build` with the final Linux binaries, including as root in Alpine and
  Debian.
- **Release build ready:** a commit status on H; success only after assembly and
  the native Builder checks pass. If it fails, use **Re-run failed jobs** in that
  preparation run; Tests and Frozen version candidate only check that run's
  `version` job in the attempt H records, so the rerun doesn't invalidate H. It is
  informational, not a required check: branch protection cannot require it only
  for the version PR, and ordinary PRs never receive it. Merging before it passes
  is safe; the release stops at selection until the build succeeds, then you
  re-run the release.

## Snapshot (before merge)

The preparation run also builds H a second time with every released public npm
package versioned `<version>-snapshot-<first 12 of H>` (for example
`65.5.0-snapshot-5dfdba72fbef`). The versions are rewritten in a deterministic
local commit on H, so every build job agrees on it and nothing is pushed; private
packages and Python are not part of snapshots. A release with no public npm
packages (for example only Python) skips the snapshot; the preparation run still
succeeds, so the real release is unaffected. The snapshot uses the same build,
signing and assembly as the real release; only the version strings differ, so
the snapshot is a sibling build of the files that ship, not the same bytes.

When the preparation run succeeds, `release.yml` (triggered by `workflow_run`,
only for Prepare Release dispatched on main) publishes the snapshot
payloads with `npm publish --tag snapshot` and runs native npm acceptance on the
snapshot `vercel`. For the snapshot only, acceptance also checks fresh npm and
pnpm installs (no dependency warnings, for `vercel` and for
`@vercel/cli-support`'s dependency tree, on Node.js 22 and 24) and `vercel
upgrade` from global npm and pnpm installs on macOS and Linux. PR previews
can't run these: they have no native package. Snapshot versions are prereleases, so they never move `latest`
and curl installs and self-update ignore them; a refreshed or abandoned PR never
burns a real version. `npm-publish.sh` refuses to publish anything but snapshot
versions under the `snapshot` tag. Caveats: npm sets `latest` on the first
publish of a brand-new package whatever the tag, so a new package's snapshot is
its `latest` until the merge publishes the real version over it; every
preparation run permanently publishes one snapshot version per released npm
package; and if the `release` environment ever gets required reviewers, snapshot
publishing and automatic promotion will wait for approval. The tag keeps pointing at the last snapshot
until the next preparation run.

## What merging does

`release.yml` runs on main pushes. Ordinary merges do nothing. For a merged
version PR it reads the PR's exact head **H**, takes the preparation run ID from
H's committed `.release-candidate.json`, and checks that run is
**Prepare Release** dispatched on main from H's parent and succeeded. It
copies that run's payloads into the release run and publishes them; nothing is
rebuilt, and PR CI artifacts are never used. If the build is still running or
failed, the release stops; finish or rerun the preparation run, then re-run the
release. If **M** changes `.release-plan.json` but GitHub has not linked the
version PR yet, the run fails instead of skipping; rerun it.

- **Publish:** `release.yml` / environment `release` keeps the existing npm and PyPI
  trusted-publisher identity. `vercel` is published to `canary` and waits for
  promotion. Other stable packages go straight to `latest`, unless that would move
  `latest` backward (then `release-H`); prereleases use `canary`. Native npm
  dependencies publish first, other packages keep pnpm order from H, and `vercel`
  publishes last. Python releases are live once published.
- **Accept:** native npm acceptance runs when this release published the CLI. On
  macOS, Linux and Windows it installs `vercel@X` from npm and checks that the
  launcher ran the native binary, also with an opt-out
  (`VERCEL_CLI_USE_NATIVE_BINARY=0`), which no longer applies. On Windows it also checks the
  installed binary's Authenticode signature. A missing native package is
  downloaded on every platform.
  Then it runs the smoke checks, and the Builder checks on macOS and Linux.
- **Finish:** package tags and GitHub releases point to H. Existing tags and
  assets are not replaced.
- **Promote:** once acceptance and finish pass, the same run moves `vercel` from
  `canary` to `latest` (see below).

## Promote to latest

Promotion runs automatically at the end of a merged release. If acceptance fails,
`vercel` stays on `canary` and users keep the previous `latest`. To recover (for
example from a flaky acceptance job), use **Re-run failed jobs** on that merge's
Release run: acceptance, finish and promotion run again, and promotion happens
automatically once they pass. `release.yml` has no manual dispatch; to run
promotion again on a release that already succeeded, use **Re-run all jobs** on
its Release run (existing versions are skipped and promotion is idempotent).

Before publishing anything, release and snapshot publishing ask npm to accept
trusted publishing for every package in the saved manifest, and stop if any is
refused, so a missing trusted publisher can't leave a release half published.
Packages then publish dependencies first: libraries and Builders, then
`@vercel/cli-support`, then the native platform packages (whose binaries pin exact
Builder versions), then `@vercel/vc-native`, then `vercel`.

If npm refuses trusted publishing for a package, the **Check npm trusted
publishing** step fails before anything publishes, and the run summary shows npm's
response for each package. Fix that package's trusted publisher, then use
**Re-run failed jobs**.

Promotion reads the saved npm manifest. It refuses to continue unless npm has the
exact saved `vercel` tarball, then moves `latest` to that version. It never moves `latest`
backward and never promotes prereleases. It then marks the `vercel` GitHub release
latest and publishes CLI release notes. Rerunning promotion is safe.

To stop a bad release before merge, do not merge; after merge, a failed
acceptance holds `vercel` on `canary`. Only `vercel` waits: the native
platform packages, `@vercel/vc-native`, `@vercel/cli-support`, other npm
packages, and Python are live once published. Installing `vercel@latest` still
resolves its own older exact-version native dependencies.

## Retries

The Release run saves a copy of the files before it publishes any package.
Use **Re-run failed jobs** on that same run. Even **Re-run all jobs** uses the
first successful copy, including after a rebuild in Prepare Release.
If that copy expires or is missing, the retry stops.
If the run never saved a copy, retry after Prepare Release succeeds.

The publisher checks the SHA-512 of every npm tarball before the first npm write.
If a file differs from its manifest, the release stops.

A new preparation run builds a new candidate. Payloads expire after 30 days.

- If an npm version exists, its `dist.integrity` must match the saved tarball.
  This applies to libraries, native packages and the CLI, including snapshots.
  If the digest differs or is missing, stop and check the original release files.
  PyPI keeps its existing version check.
- Only a real registry 404 means absent. Authentication, network, and other lookup
  failures stop publication. A failed npm write gets one version lookup, not an
  automatic mutation retry; if the version now exists it is treated like an
  existing version.
- Skipped versions are not retagged.
- When `vercel` already exists with the saved bytes, it counts as this release:
  native acceptance, promotion, and release notes still run.

A code defect requires a new version, not a retry.

## Verify and retain npm package hashes

The snapshot and release jobs check each package against the full npm registry
record. This includes library releases without a CLI version. The name, version,
GitHub publisher marker, publication time and SHA-512 must pass verification.
The job retries a registry read if the connection fails or a new version
takes time to appear. These reads share a limit of six attempts per package.
A different hash stops verification immediately. The job never retries a publish.

On success, the job checks the entire npm manifest. On failure, it checks
only the names, versions and hashes in the current attempt's publish receipt.
The run still fails. An empty receipt or a Python-only release has no records.
If the job stops before confirmation or verification, compare the saved
manifest with npm before you retry. See **Retries** above. Never use a new
build to fill a gap in an older release.

Download `npm-integrity-<job>-attempt-<n>` from the release run. Its
`npm-integrity.json` contains the package name, version, SHA-512, source and
publication time. It excludes the private source revision and release plan.
The default check compares npm metadata. To also check the files that npm
serves, use the original manifest from the trusted preparation run.

```sh
node utils/npm-release-integrity.mjs --download "$PAYLOAD/npm/manifest.json"
node utils/store-npm-integrity.mjs npm-integrity.json
```

The second command only validates the report. GitHub artifacts expire. For
long-term retention, the database owner must apply
`utils/npm-release-integrity.sql` once and grant the writer access. After
that, set the repository variable `NPM_INTEGRITY_STORE_ENABLED` to `true`.
The **Store verified npm release hashes** job reads the saved report by ID.
It cannot publish packages. Only its write step uses `CLI_RELEASE_NOTES_DATABASE_URL`.
If the import fails, acceptance and promotion can still proceed. Fix the
database problem and rerun the storage job to import the same report.
Use `--apply` only for an approved import.
Import verified reports from before activation while they are still available.

The separate `npm_release_integrity` table keeps one record per package and
version. A different hash stops the entire import. For matching hashes, a
saved release manifest takes priority over a copy from npm (`npm-registry`).
The CLI release notes table and promotion step stay separate. These records
do not create npm provenance.

## Cutover checklist (repository administration)

The code change replaces the legacy updater, fabricated `Summary` status, main
rebuild publisher, verification-only dispatch, and manual source-building Python
publisher in one change. The existing `release` and `code-signing` environments
remain; do not change registered workflow names gratuitously.

Before enabling the first release:

1. Let any running legacy publication finish and clear queued legacy Release runs.
   Rerunning an old run uses its old workflow definition, even after this PR merges.
2. Require **Frozen version candidate** alongside **Summary**, retaining existing
   Vercel/CODEOWNER/signed-commit requirements. Enable stale-review dismissal or
   approval of the most recent push so refreshing the candidate needs fresh review.
   These are GitHub settings, not settings a workflow file changes automatically.
3. Confirm `code-signing` and `release` permit only the intended main release jobs,
   and npm/PyPI still trust `release.yml` with environment `release`. This
   includes `@vercel/cli-support`; candidate `vercel` tarballs pin it as an
   optional dependency.
   Enable **Allow npm dist-tag** on the `vercel` trusted publisher, which
   promotion needs.
4. Close the obsolete automatic `changeset-release/main` PR if one remains.
5. After the cutover lands, prepare a **fresh candidate**, run its full CI, review,
   and merge. Do not force-merge an old trial candidate.

No branch-protection/environment changes, workflow dispatches, signing, or registry
writes are performed merely by editing this repository. Validate those external
settings during rollout.

## Scope and other workflows

This flow covers Changesets-managed public npm packages, generated native CLI npm
packages/binary assets, and the versioned Python runtime/workers packages. The
independently versioned Rust crate remains on `release-crates.yml`; it is outside
Changesets and is not an alternate publisher for a version-candidate release.
The older metadata-only `release-dry-run.yml` is a nonpublishing diagnostic, not a
release entry point or an additional approval gate.

## Checks and recovery

After a release, inspect its Actions summary and:

```sh
npm view vercel version
npm dist-tag ls vercel
```

Acceptance failures do not undo a publication that already reached npm. Retry
transient test/notes failures against the saved release. Fix code defects forward.
An authorized npm maintainer can move `latest` manually when necessary:

```sh
npm dist-tag add vercel@<known-good-version> latest
```

This does not replace package bytes or change already-installed versions.
