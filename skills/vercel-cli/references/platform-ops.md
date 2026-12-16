# Platform Operations

## Alerts

An alert is an observed event; an alert rule (managed with `vercel monitors`) is a configured trigger with notification routing. Inspect the API-owned rule schema (`vercel monitors schema`) before authoring a rule, and discover metric IDs and dimensions from the metrics schema. Built-in and custom rules have different scope requirements; do not copy a body between them without checking the schema.

An alert group's summary and key findings, shown by `--ai` and in the JSON `ai` field, are generated analysis rather than observed evidence. Confirm them with logs, metrics, or deployment data before reporting them as the cause.

## Usage and Account Changes

Bound usage queries to the requested window and grouping. Missing plan or permission data is not zero usage. `vercel billing usage` costs are gross accruals before credits and discounts: an upper bound, not an invoice amount, a payment, or overage after credit drawdown. Table output states this; JSON output does not. The credit balance is omitted for custom date ranges, so its absence does not mean the team has no credit. Billing and purchase operations can change paid account state; keep them within the user's authorized purchase and target.

Token values are credentials, not ordinary account metadata. Avoid exposing them when listing or describing account state.

## CLI upgrades

Preserve project and CI version pins. For a requested update, check `vercel upgrade --dry-run --json`. If `installationType` is `"installer"`, run `vercel upgrade`. For a global install, use the owning package manager or [switch to the standalone installer](../SKILL.md#setup) if the user wants to switch. If detection fails, run `vercel doctor` before changing any installation.

## Spend Management Budgets

`vercel billing budgets` manages budgets on on-demand spend after included credit. Without `--organization`, `--project`, or `--product`, `set`, `inspect`, and `remove` act on the team budget, and `list` and `alerts` show every scope; pass one of them to target or narrow to another budget. `--organization` takes the organization slug or ID from any team; reading that budget needs the organization admin or viewer role, and changing it needs admin. `inspect` compares this cycle's spend with the budget; a missing spend value is unknown, not zero. Budget alerts (`vercel billing budgets alerts`) are thresholds reached, not the observability alerts that `vercel alerts` shows.

`set` creates or updates a budget; an update keeps the existing pause and webhook settings unless those options are passed. `--pause` stops usage when spend reaches the budget: every project and production deployment for a team budget, or that project for a project budget. Check `vercel billing budgets set --help` for what other budgets support. Pausing takes sites offline, so set `--pause` or a webhook only when the user asked for it, for the budget they named. `remove` needs `--yes` when it can't prompt; pass it only after the user confirmed the removal.
