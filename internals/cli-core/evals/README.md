# Vercel CLI Evals

Bare-bones evals infrastructure for the Vercel CLI using [@vercel/agent-eval](https://github.com/vercel-labs/agent-eval). Evals are colocated in `internals/cli-core/evals/` so CLI maintainers can own them. Scripts are in the CLI `package.json` (collocated with the `build` script).

**Status:** Evals: **non-interactive** (prefer non-interactive flags for `vercel link`), **link** (perform a fresh non-interactive `vc link` and verify linked project state), **build** (run `vc build` on a minimal static site), **login-whoami** (verify CLI is logged in and `vercel whoami` returns the current user), **login-not-logged-in** (exercise the CLI behavior when no credentials are present and the user attempts to log in), **env/** (all env evals in one directory: **env/ls**, **env/add**, **env/pull**, **env/update**, **env/remove**). The runner discovers evals recursively in `evals/evals/` (any dir with PROMPT.md + EVAL.ts + package.json). If none are found it exits successfully; if any exist it runs `@vercel/agent-eval`. Add evals under `evals/evals/<name>/` (or nested, e.g. `evals/evals/env/add/`).

**Env evals and unique keys:** Evals that create env vars (env/add, env/update, env/remove) require a **unique variable name per run** (e.g. `EVAL_ADD_<timestamp>`, `EVAL_UPDATE_<timestamp>`, `EVAL_REMOVE_<timestamp>`) so concurrent or repeated runs do not overwrite the same variable. The prompt instructs the agent to choose such a key and write it to `env-key-used.txt`; the EVAL asserts the prefix.

## Structure

```
internals/cli-core/
├── package.json      # Contains test:evals and test:evals:dry scripts
├── evals/
│   ├── evals/        # Eval fixtures (PROMPT.md + EVAL.ts + package.json; discovery is recursive, e.g. env/add, env/ls)
│   ├── experiments/
│   │   └── cli.ts
│   ├── run.ts        # Discovers evals → 0 evals: exit 0; 1+: run agent-eval
│   └── .env.example
└── dist/
    └── vc.js         # Local CLI build (agents can use this instead of npm install vercel)
```

## Commands

From `internals/cli-core/`:

- **`pnpm test:evals:dry`** — Preview what would run (no API calls, no credentials needed).
- **`pnpm test:evals:local-fixture`** — Write dashboard-compatible fixture results under `evals/results/` (no agent, Vercel API, Neon, or database needed).
- **`pnpm test:evals`** — Run evals (requires credentials; add evals first).

To run a specific auth-state matrix locally, you can set:

- `CLI_EVAL_AUTH_STATES=logged-in,not-logged-in` — run evals twice, once for each auth state (propagated as `CLI_EVAL_AUTH_STATE` for eval code).

To run a subset locally, you can set:

- `CLI_EVAL_EVALS=build,non-interactive` — run only the listed eval fixtures.
- `CLI_EVAL_EXCLUDE=marketplace/install-neon-postgres,marketplace/multi-product-install` — skip fixtures that require unavailable marketplace providers or live resources.

## Local Runs Without Neon Or A Database

There are two useful local modes that do not require Neon or the centralized dashboard database:

1. Preview the eval matrix and discovered fixtures:

   ```bash
   cd internals/cli-core
   pnpm test:evals:dry
   ```

   Dry runs exit before Vercel env/OIDC setup, credential checks, setup hooks, and `agent-eval` execution.

2. Generate local dashboard-ingestion fixtures:

   ```bash
   cd internals/cli-core
   pnpm test:evals:local-fixture
   ```

   This writes files shaped like `agent-eval` output to `internals/cli-core/evals/results/cli-local/fixture/<timestamp>/...`, including one `summary.json` and `run-1/result.json` per eval. Use this to test result upload/transform tooling without running agents, Vercel CLI commands, Neon, or Postgres.

For a real local agent run that avoids unavailable Neon/resource creation, skip the marketplace resource fixtures and keep the run to one matrix variant:

```bash
cd internals/cli-core
CLI_EVAL_SKILLS_MODES=with-skills \
CLI_EVAL_EXCLUDE=marketplace/install-neon-postgres,marketplace/multi-product-install \
pnpm test:evals
```

That still requires `AI_GATEWAY_API_KEY` and either `VERCEL_OIDC_TOKEN` or `VERCEL_TOKEN`, because the agent and live Vercel CLI evals run. It does not require the centralized dashboard database; CI and local tooling upload or inspect the raw `evals/results/` folder separately.

## Coverage Review

See [`COVERAGE.md`](./COVERAGE.md) for the current eval strength assessment, newly added command coverage, and remaining high-value gaps.

## Using Local CLI Build

When evals are added, agents in the sandbox can use the local CLI build (`dist/vc.js`) instead of installing from npm. Configure this in experiment setup or sandbox environment:

- Set `PATH` to include `internals/cli-core/dist` so `vc` or `vercel` commands use the local build
- Or install globally: `npm install -g internals/cli-core/dist/vc.js`

## CI

The GitHub Action runs on **pull requests** that touch `internals/cli-core/**`. It runs `pnpm test:evals` from `internals/cli-core/`. Evals use **separate repo secrets** (EVAL\_\*) so you can point to a dedicated evals team:

| GitHub secret             | Passed as env       | Purpose                                |
| ------------------------- | ------------------- | -------------------------------------- |
| `EVAL_AI_GATEWAY_API_KEY` | AI_GATEWAY_API_KEY  | Agent + classifier (required)          |
| `EVAL_TOKEN`              | VERCEL_TOKEN        | Vercel API / sandbox (as in test.yml)  |
| `EVAL_TEAM_ID`            | CLI_EVAL_TEAM_ID    | Evals team ID                          |
| `EVAL_PROJECT_ID`         | CLI_EVAL_PROJECT_ID | Evals project ID (optional; see below) |

Until these are set and evals exist, the job fails with a clear message. See `.github/workflows/cli-evals.yml`.

**Ephemeral projects:** If `CLI_EVAL_PROJECT_ID` is not set, the runner creates an ephemeral project per eval run (using `VERCEL_TOKEN` and `CLI_EVAL_TEAM_ID`), links the sandbox to it, and deletes it after the run. To use a fixed project instead, set `CLI_EVAL_PROJECT_ID` (e.g. via `EVAL_PROJECT_ID` in CI).

**Matrix (with/without skills):** By default the runner runs each eval twice: once with the CLI skills directory copied into the sandbox (`with-skills`) and once without (`without-skills`). Set `CLI_EVAL_SKILLS_MODES=with-skills` or `CLI_EVAL_SKILLS_MODES=without-skills` to run only one. Set `CLI_EVAL_PROJECT_MODES=linked-project,no-linked-project` to also vary project mode (cross product with skills).

## Getting credentials

Same pattern as other CLI workflows: **VERCEL_TOKEN** (long-lived access token) for Vercel API/sandbox, plus **AI Gateway API key** for the agent.

1. **Vercel token:** Create a [Vercel access token](https://vercel.com/account/tokens) with access to the evals team. Add as repo secret `EVAL_TOKEN` (workflow passes it as `VERCEL_TOKEN`).
2. **AI Gateway API key:** [AI Gateway → API Keys](https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys) in the dashboard → Create key → add as repo secret `EVAL_AI_GATEWAY_API_KEY`.
3. **Local:** put `AI_GATEWAY_API_KEY` and (if needed) `VERCEL_TOKEN` in `internals/cli-core/evals/.env`.
