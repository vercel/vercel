# When a test fails

Find out why a Storm Suite test failed, decide whether your change caused it, and what to do when it didn't.

storm and the Storm Suite are new, and you will find bugs. When a failure looks like a problem with the tooling and not with your change, tell us in `#coord-vercel-cli` on Slack.

## Read the failure

A failed test prints a failure report, in your terminal or in the CI job's log. It has three parts:

- **The CLI.** Each `vercel` invocation, with its arguments and its output.
- **The requests.** Each request the CLI sent, with its status.
- **Testserver.** The factory calls and API requests in the test's container, the test's part of the container log, and a URL to the container's full output.

A failed test is retried once. A test that passed on its retry shows `(retry x1)`, and the job log still has a `storm-suite attempts` line with the first attempt's errors.

To read a local run again after it ends, use the `storm runs` commands in `internals/storm-suite`. storm's `read-run-output` skill shows how to find the run, its failed tests, and its logs: `storm skills get read-run-output`.

## Decide whether your change caused it

- **The failure is in a command you changed.** Your change is the likely cause. Fix the change.
- **The failure is in a command you didn't change, and it passes on `main`.** Your change can still be the cause, for example through shared code. Check that first.
- **The failure is not your change.** For example, the test is flaky, or it fails on `main` too. Don't change the test to make it pass. Quarantine it.

## Quarantine a test

A quarantined test still runs, and its failure still shows in the log, but it doesn't fail the check.

1. Open a GitHub issue for the failing test.
2. Add an entry to `internals/storm-suite/quarantine.ts`:

   ```ts
   {
     file: 'test/commands/link/picker.test.ts',
     test: 'link with a TTY',
     issue: 'https://github.com/vercel/vercel-internal/issues/2618',
     since: '2026-11-03',
   },
   ```

   Leave out `test` to quarantine the whole file. To name a test inside a `describe`, join the names with `>`.

3. Make the entry its own pull request. The pull request that fixes the test removes the entry.

The README's "Quarantine" section has the details.

## When many pull requests fail at once

If the suite fails on many pull requests at the same time, and they don't touch the failing commands, the cause is probably the Testserver build, not any one change.

The suite runs on the `stable` Testserver build. A job in vercel/front promotes vercel/api's `main` to `stable` when vercel/front's own Testserver tests pass. The CLI's tests don't take part in that promotion. So:

- A vercel/api change can reach `stable` without any CLI test checking it, and fail the suite for every pull request.
- `stable` usually trails vercel/api's `main` by less than an hour. When vercel/front's tests fail, the promotion stops, and `stable` can trail by many hours.

When this happens, tell us in `#coord-vercel-cli`. Making the CLI's tests part of the promotion is planned work.

One kind of these failures names a factory. When a vercel/api change breaks a factory that the suite seeds with, every test that seeds fails, often with `FactoryOutputError`. [Seed the data a test needs](seed-data.md#when-a-factory-breaks) says how to fix it.

## When your change needs vercel/api code that isn't on `stable`

A test can fail, or skip with a note that a service "is not on this Testserver build", because the vercel/api code it needs is not on `stable` yet. [Test what Testserver doesn't serve](testserver-coverage.md) says what to do.
