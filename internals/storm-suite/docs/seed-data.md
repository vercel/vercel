# Seed the data a test needs

A test seeds its data through Testserver's **factories**. A factory is an endpoint on Testserver, under `/_/factories/`, that writes a record such as a user or a project straight into Testserver's databases. It skips the API, so a test can set up the state it needs in one call.

Paths in this guide are relative to `internals/storm-suite/`. The README's "Factory layer" section describes the code in full.

## Seed with `login()` and `seed`

Most tests need only `login()`. It seeds a user, a Pro team, and a token, and makes them the identity that `cli` and `api` use. It returns them as `user`, `team`, and `token`. Its options seed a little more:

- `login({ project: { name, framework: null } })` also seeds a project that the team owns, and returns it as `project`.
- `login({ teams: [{ prefix: 'other' }] })` also puts the user on extra teams, and returns them as `teams`.
- `login({ team: { slug } })` fixes the team's slug.
- `login.dpop({ token: 'unbound' })` saves a DPoP login for the CLI, in place of `--token`. `token: 'bound'` also seeds a token bound to the saved key. Run with the `cli` it returns to read that login; the `cli` fixture runs with the DPoP flag off. `api` still uses the classic token. The README's "Writing a test" section has the details.

The `seed` fixture seeds more:

| Call                      | Seeds                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| `seed.user()`             | A user                                                                                                 |
| `seed.teamlessUser()`     | A user on no team                                                                                      |
| `seed.team({ ... })`      | A team                                                                                                 |
| `seed.project({ ... })`   | A project, with `framework`, `buildCommand`, `rootDirectory`, and `git` (a linked repository)          |
| `seed.token({ ... })`     | A token, such as a project-scoped one (`projectScope: 'project-only'`)                                 |
| `seed.dpopToken({ ... })` | A DPoP-bound Vercel CLI app token, and the CLI's OAuth app. `login.dpop({ token: 'bound' })` calls it. |

Run as another token with `as: token` on a `cli.run` call.

Each `login()` seeds new records with random ids, so the tests in a file don't see each other's data. Give anything you read back an explicit unique name.

## Seed other data

The suite covers seven factories: `users`, `teams`, `projects`, `tokens/tokens`, `oauth2/apps`, `oauth2/dpopTokens`, and `vercelCi/invocations`. vercel/api has many more, such as domains, aliases, deployments, DNS records, and integrations. The list is in vercel/api's `testserver/factories/src/server.ts`.

The suite owns its factory client, in `src/seed/`:

- `definitions.ts` holds one definition for each factory: its path, and zod schemas for its input and its output.
- `factories.ts` is the client a test calls, such as `factories.teams.build(data, options)`. It checks each call against the definition before it sends it.
- `seeder.ts` builds `seed.*` and `login()` on the client.

### The factory exists in vercel/api

1. Add a definition to `definitions.ts`, at the key path of the factory's path. The client picks it up from there.
2. Read the factory's source in vercel/api, and say in each field's doc comment what the factory does with it.
3. In `output`, declare only the fields that a test reads, such as an id. Each declared field is one more way for a vercel/api change to break every test that uses the factory.
4. If `seed.*` should set it, add it in `seeder.ts`, with a unit test in `src/seed/seeder.test.ts`.
5. Add a test in `test/seed/` that seeds the record and reads it back through `api()`.

### The factory doesn't exist yet

Add it to vercel/api first:

1. Write the factory in vercel/api's `testserver/factories/src/`, or reuse a package's test factory, such as `@api/domains-test-factory`.
2. Register it in `testserver/factories/src/server.ts`.
3. After the vercel/api pull request merges, wait until the `stable` Testserver build has it. Then add its definition to the suite, as above.

vercel/api's Testserver `readme.md`, "Test factories", has examples of factories and their options. Ask in `#project-api-testserver` on Slack when you need help with a factory.

To try a definition before the vercel/api pull request merges, run the suite against that pull request's Testserver build. [Testserver builds](testserver-builds.md) says how.

## When a factory breaks

A vercel/api change can change what a factory takes or returns. Then every test that seeds fails, often with `FactoryOutputError`. The error names the factory, the field, and the vercel/api commit that the definition was last checked against (`CHECKED_AGAINST` in `definitions.ts`).

Fix the definition, or the seeder, in one pull request. Set `CHECKED_AGAINST` to the short commit of the Testserver build that the suite passed on: the end of the build's name, `<UTC time>__<short commit>`.
