# Write a test

Write a Storm Suite test when you change command behavior that calls the Vercel API. Pure logic, such as parsing, formatting, and argument handling, gets a unit test under `internals/cli-core/test/unit/commands/<command>/` instead.

Paths in this guide are relative to `internals/storm-suite/`. The README's "Writing a test" section has every option of `cli.run`, the `auth` modes, and tests with several teams.

## Where the file goes

Put the test in `test/commands/<command>/<action>.test.ts`. The folders mirror the unit tests in `internals/cli-core/test/unit/commands/`. Helpers for one command go in that command's `setup.ts`. Helpers that more than one command uses go in `src/`.

The fastest start is to copy a test for a similar command and change it. `test/commands/project/add.test.ts` is a short example.

## What a test does

Each test does three things:

1. **Seed.** `login()` creates a new user, a Pro team, and a token in Testserver. It makes them the identity that `cli` and `api` use, in one step. `login.dpop({ ... })` saves a DPoP login for the CLI instead; run with the `cli` it returns. [Seed the data a test needs](seed-data.md) covers other data.
2. **Run.** `cli.run(args)` runs the `vercel` CLI built from your checkout. It adds `--token`, `--scope`, and the API URL for you.
3. **Check.** Check the exit code first, with stderr as the message: `expect(r.exitCode, r.stderr).toBe(0)`. Then check the writes the CLI sent, and the state the server ended in.

## Check the result

| To check                       | Use                                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The writes the command sent    | `expectApiWrites(r, [...])` from `src/requests.ts`. It checks every POST, PUT, PATCH, and DELETE, in order. Pass `[]` for no writes.                                                                                                                                                                                      |
| What the server stored         | `api(path)` returns parsed JSON and throws on an error. `api.raw(path)` returns the `Response`.                                                                                                                                                                                                                           |
| The output                     | `r.stdout` and `r.stderr`, with ANSI codes removed.                                                                                                                                                                                                                                                                       |
| Every request, reads included  | `r.requests`, or `requestLines(r.requests)` for `METHOD /path STATUS` lines.                                                                                                                                                                                                                                              |
| How each request authenticated | `r.requests[i].requestHeaders.authorization`: the scheme, as `Bearer <token>` or `DPoP <token>`. A record shows the values of a default list of standard headers, such as `content-type`, and hides the rest. To read another header, add it with `test.override({ recordHeaders: ['dpop'] })` in the file or `describe`. |
| Local files                    | `listFiles(dir)` from `src/files.ts`, and `readLink(dir)` from `src/project-link.ts` for `.vercel/project.json`.                                                                                                                                                                                                          |
| Telemetry                      | Run with `env: TELEMETRY_DEBUG_ENV`, then `expectTelemetryEvents(r, [...])`, both from `src/telemetry.ts`.                                                                                                                                                                                                                |

The writes show what the CLI asked for. The server state shows what it achieved. Check both.

## Test a command that prompts

By default a call runs as a script does: no stdin, and `CI=1`, so the CLI never prompts. Pass `--yes`, or run it at a terminal with `cli.interact(args, { terminal: true }, async (session) => { ... })`. `test/commands/project/rm.test.ts` is an example.

- `session.waitFor(text)` waits until the text appears in the output. It fails after 10 seconds.
- Wait for each prompt before you answer it, and answer every prompt.
- For a command that runs until stopped, such as `vercel dev`, call `session.stop()` in the block.

## Rules

- Call `login()` first, in each test. Don't share seeded data through `beforeAll`.
- Don't change the CLI's login after `login()`. To check one run with another login, pass options to that run, such as `auth: 'flag'`.
- The tests in a file share one Testserver container. Don't rely on a fresh container.
- Give a unique name to anything you read back, with `uniqueName(prefix)` from `src/names.ts`.
- Don't use sleeps. Wait on server state with `expect.poll(() => api(...))`.
- Pin what the CLI does today, even when it looks like a bug. File the bug as a GitHub issue, and link it from a comment in the test. A new test should never change what the CLI does.
