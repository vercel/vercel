# `vercel billing usage` JSON output

`--json` emits a single JSON object on stdout. Costs are accrued before credits and discounts, not final invoice amounts.

The default range uses the monthly usage subscription's period when available, falling back to the account's billing period. Explicit `--since` and `--until` take precedence.

If the API reports costs available in another currency, the command exits with code 1 and a diagnostic on stderr instead of emitting partial totals or JSON. Choose a range within the current billing currency or view usage in the dashboard.

JSON preserves raw costs. Human output uses `<$0.01` or `<0.01 MIUs` for positive costs that would round to zero, with corresponding `>` bounds for negative costs. True zero costs remain `$0.00` or `0 MIUs`.

- `period`: `from` and `to` ISO timestamps; `context`: account, team, or organization slug with `--organization`.
- `costUnit`: `USD` or `managed_infrastructure_units`, applying to all costs.
- `services[]`: `name`, `product` (stable slug), `quantity`, optional `unit`, `cost`, `included`, and `category` (`usage` or `subscription`). `unit` is a display label, not an enum. Subscription quantities are peak sampled license counts. Zero-usage rows are retained.
- `totals`: `cost`.
- Optional `creditBalance`: current `currency`, `allocated`, `used`, `remaining`, and optional `cadence`; omitted for custom date ranges and for an organization team's own slice.
- Optional `costAttribution`: `calibrated_estimate` or `uncalibrated_estimate` when the API sends it. Present for an organization team's own slice and for `--organization --group-by team`. Omitted for a standalone team and for `--organization` without team grouping.
- `--breakdown`: adds `breakdown.period` and `breakdown.data[]` with `periodKey`, `services`, and `totals`.
- `--group-by`: adds `groupBy.dimension` and `groupBy.data[]` with `name`, `services`, and `totals`.

## Hobby

Hobby teams have no costs, so the command shows usage against the Hobby included amounts instead. It reads the included amounts from `GET /v1/billing/pricing` and usage from `POST /v1/usage-metrics/query`, the source of the dashboard's usage charts. The default range is the last 30 days, since Hobby limits are measured over a rolling 30 days; explicit `--since` and `--until` take precedence.

Hobby supports `--group-by project`, `--group-by region`, and `--breakdown daily|weekly|monthly`. `--group-by team` requires `--organization`, which shows organization costs rather than Hobby allowances. `--breakdown` can't be combined with `--group-by`.

Unlike cost output, where `groupBy` and `breakdown` are objects with `data[]`, Hobby JSON emits `groupBy` or `breakdown` as a string at the top level and attaches `groups[]` or `periods[]` to each allowance.

Only the allowances that pause projects when used up are shown: Active CPU, Provisioned Memory, Function Invocations, CDN Requests, Fast Data Transfer, and Fast Origin Transfer. `HOBBY_ALLOWANCE_METRICS` in `hobby.ts` maps each pricing product to its usage metric.

- `plan`: `hobby`; `period` and `context` as above. There are no `costUnit`, `services`, or `totals` fields, so missing costs can't be read as zero.
- `limitIncrease`: `multiplier` and `expiresAt` (ISO) of an active temporary limit increase, or `null` when there is none or the caller's role can't read the team's billing information.
- `allowances[]`, closest to its limit first: `name`, `product` (pricing product slug), `metric` (usage metric slug), `used`, `included` (the plan's amount), `limit` (`included` times any active increase), optional `unit` (display label of `used`, `included`, and `limit`), `percentUsed` (of `limit`), `period` (`rolling_30_days`), and `overage` (`blocked` means usage past `limit` pauses projects and isn't billed).
- `--group-by` (`project` or `region`): adds top-level `groupBy` (`project` or `region`) and `groups[]` on each allowance with `id` (project ID, region code, or `null` when unattributed or global), `name`, `used`, and `percentUsed` (of `limit`), sorted by `used` descending.
- `--breakdown` (`daily`, `weekly`, or `monthly`): adds top-level `breakdown` (`daily`, `weekly`, or `monthly`) and `periods[]` on each allowance with `periodKey` (`YYYY-MM-DD`, `YYYY-Www`, or `YYYY-MM`), `used`, and `percentUsed` (of `limit`), ordered chronologically.

Zero-usage rows returned by the usage API (and zero-usage periods) are hidden in terminal output and retained in JSON.

## Migration

These changes apply to aggregate, breakdown, and grouped output:

| Previous field                              | Replacement                                                                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `pricingQuantity`, `totals.pricingQuantity` | `cost`, `totals.cost`; the old values were costs, not usage quantities.                  |
| Service or top-level `pricingUnit`          | Top-level `costUnit`, not product `unit`.                                                |
| `billedCost`                                | No direct replacement. `cost` is a gross upper bound, not overage after credit drawdown. |
| `effectiveCost`                             | Removed; no net-cost replacement.                                                        |
| `chargeCount`                               | Removed.                                                                                 |

Product `quantity` and `unit` are new fields, not renames of earlier fields. Use `product`, not the display `name`, to identify products in scripts.
