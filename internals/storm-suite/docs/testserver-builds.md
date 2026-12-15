# Testserver builds

Choose the Testserver build that a run uses. Run against the build of a vercel/api pull request when a change needs vercel/api code that is not merged.

Run every command in this guide from `internals/storm-suite`. Before you use a storm command, run it with `--help`.

## Concepts

- A **build** is one version of Testserver, such as `20261105T041247Z__65203e5`. Its name is a UTC time and a short commit.
- A **build channel** is a name that moves from build to build.
  - `stable` is the default, and the suite pins it in `storm.config.ts`. A cron job in vercel/front promotes the newest `main` build to `stable` every 20 minutes, when vercel/front's Testserver tests pass. The CLI's tests don't take part in that promotion.
  - `latest_main` is the newest build of vercel/api's `main` branch.
- A **PR build** is a build of one vercel/api pull request. vercel/api's `Testserver` workflow makes one for each push to the pull request. It builds the pull request merged into its base branch. In a stack, the base branch is the pull request below, so the PR build of the top pull request contains every pull request in the stack.
- The **head commit** of a pull request is the newest commit on its branch. Each PR build comes from the workflow run for one head commit.
- A **PR build reference** names a vercel/api pull request as the build: `pr:<N>`, such as `pr:104196`, or the pull request's URL, which storm changes to `pr:<N>`.

A run with `pr:<N>` uses a PR build of the pull request's head commit. If no PR build of that head commit exists, the run stops. It does not wait, and it does not use a PR build of an older head commit.

storm reads the head commit from GitHub on this machine. If the pool has a Testserver sandbox that was made for `pr:<N>` on that head commit, and its PR build has not expired, storm uses it. Otherwise storm reads the runs of the `Testserver` workflow and uses the newest PR build of the head commit. storm uses the first GitHub token it finds: `GITHUB_TOKEN`, `GH_TOKEN`, or the output of `gh auth token`. The token must be able to read vercel/api and its Actions. The token stays on this machine.

## Choose a build

- Use `stable` for the required check. It is the build in `storm.config.ts`.
- Use `latest_main` for vercel/api code that is merged but not in `stable` yet.
- Use `pr:<N>` when the change needs vercel/api code in an open pull request.
- Don't write a PR build reference in `storm.config.ts`, and don't commit one.

## Know when you need a PR build

- Tests skip with a note that a service "is not on this Testserver build", such as `api-domains-registrar is not on this Testserver build`. The build does not have the service.
- Tests fail on vercel/api behavior that an open vercel/api pull request adds.

In each case, find the vercel/api pull request before you change the tests.

## Run against a vercel/api pull request

1. Find the number of the pull request. In a stack, use the top pull request. For example, run `gh pr list --repo vercel/api --author @me --json number,headRefName,baseRefName`, or `gh pr view <branch> --repo vercel/api --json number,headRefOid`.
2. Run `gh pr checks <N> --repo vercel/api`. Make sure that `Bundle & Publish` passed on the newest push.
3. Run `storm test --testserver-build pr:<N> test/commands/<command>`. Add `--json` to read the result as data.
4. In the JSON result, read `resources.testserverPool.facts.build`. Make sure that `pullRequest.headSha` is the pull request's head commit. `resolved` is the PR build.
5. After a new push to the pull request, wait for `Bundle & Publish`, then run the same command again. The run finds the new PR build.

To make one Testserver sandbox on the PR build, run `storm ext testserver pool create --build pr:<N> --ttl 10m --json`, and read `pullRequest.headSha` and `resolvedBuild`. To list the sandboxes in the pool, run `storm ext testserver pool list --json`.

With `--testserver-create=false`, a run with `pr:<N>` uses only the pool's sandboxes on that PR build, and makes no new ones.

To make runs more reliable, for example before a demo, make the sandboxes first: run `storm ext testserver pool create --build pr:<N> --json` once for each sandbox. A run with `pr:<N>` then reads only the head commit from GitHub, and its `Build: …` line ends with `(from the pool)`. A sandbox lives for its TTL, 5 hours or less. After a new push to the pull request, runs don't use these sandboxes.

## If a run stops

A run that stops on a PR build ends with the error `resource_refused`. Read `data.refusal` in the error document: it is the reason. Read the facts of the refusal in `data.data`. `pool create` ends with the reason itself in `reason`, and its facts in `data`.

- `pull_request_unreadable`: storm could not read the pull request from GitHub. In the facts, read `kind` and `tokenOrigin`. Run `gh auth status`, then `gh auth login`, or set `GITHUB_TOKEN` to a token that can read vercel/api. Run the command again.
- `pr_build_not_ready`: the newest PR build is not from the head commit. In the facts, read `headSha` and `newest`. Run `gh pr checks <N> --repo vercel/api`. If `Bundle & Publish` is running, wait until it passes, then run the command again. If it failed, read its log, and don't run the command again until a PR build passes.
- `pr_build_expired`: the PR build is 7 days old or more, and Testserver no longer uses it. Push to the pull request, or run its `Testserver` workflow again. Then run the command again.
- `pr_builds_unlisted`: storm could not read the runs of the `Testserver` workflow from GitHub. In the facts, read `failure`. Run `gh auth status`, and make sure that the token can read vercel/api. Run the command again once. If it fails again, ask for help.

Don't pass a build name to get past one of these errors.

## Land the change

1. Merge the vercel/api pull request or stack.
2. Wait until `stable` contains the change:
   1. Run `gh pr view <N> --repo vercel/api --json mergedAt`.
   2. Run `storm ext testserver pool create --build stable --ttl 10m --json`, and read `resolvedBuild`.
   3. The time at the start of `resolvedBuild` is in UTC. If it is after `mergedAt`, `stable` contains the change. `stable` usually trails vercel/api's `main` by less than an hour, but it can trail by many hours when vercel/front's tests fail.
3. Run the required check of your vercel-internal pull request again, on `stable`.
4. Merge your vercel-internal pull request.

Don't merge your vercel-internal pull request while its tests pass only on `pr:<N>`.
