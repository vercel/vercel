# @vercel-internals/types

## 3.0.53

### Patch Changes

- Updated dependencies [22e53a8]
- Updated dependencies [75c70c6]
  - @vercel/build-utils@15.14.0

## 3.0.52

### Patch Changes

- Updated dependencies [a5dd3aa]
- Updated dependencies [dcc9399]
  - @vercel/build-utils@15.13.0

## 3.0.51

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [9e9c9e6]
  - @vercel/build-utils@15.12.1
  - @vercel/cli-config@0.5.1
  - @vercel/routing-utils@6.6.2
  - @vercel-internals/constants@1.0.4

## 3.0.50

### Patch Changes

- Updated dependencies [247d749]
- Updated dependencies [ffcf491]
  - @vercel/build-utils@15.12.0

## 3.0.49

### Patch Changes

- Updated dependencies [683841a]
  - @vercel/build-utils@15.11.0

## 3.0.48

### Patch Changes

- Updated dependencies [be58945]
- Updated dependencies [60a8a28]
- Updated dependencies [bfbd4ee]
- Updated dependencies [b0e7468]
  - @vercel/build-utils@15.10.0
  - @vercel/cli-config@0.5.0

## 3.0.47

### Patch Changes

- Updated dependencies [d4d8d04]
  - @vercel/build-utils@15.9.0

## 3.0.46

### Patch Changes

- Updated dependencies [a2c81d5]
- Updated dependencies [fe950dd]
  - @vercel/build-utils@15.8.0

## 3.0.45

### Patch Changes

- Updated dependencies [4f832e2]
- Updated dependencies [04322ca]
  - @vercel/build-utils@15.7.0

## 3.0.44

### Patch Changes

- Updated dependencies [5bb1bbf]
- Updated dependencies [f64d637]
  - @vercel/build-utils@15.6.0

## 3.0.43

### Patch Changes

- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel/build-utils@15.5.0

## 3.0.42

### Patch Changes

- Updated dependencies [f32d550]
  - @vercel/build-utils@15.4.2

## 3.0.41

### Patch Changes

- a977384: Show the invoice email, company name, billing address, tax ID, purchase order, and invoice language in `vercel billing overview`.
- Updated dependencies [5101269]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/build-utils@15.4.1

## 3.0.40

### Patch Changes

- 4623010: Stop waiting forever on deployments the API creates as `BLOCKED`, such as when the commit author lacks team access or a Deployment Policy rule doesn't allow the deployment. `@vercel/client` now treats `BLOCKED` as final and emits a `blocked` event. `vercel deploy` and `vercel redeploy` report the block (status, `readyStateReason`, `errorLink`, and `seatBlock.blockCode`) in human and `--json` output and exit `1`. Only a team access block suggests `vercel teams invite`; other blocks point to the reason and docs. `vercel redeploy` is never suggested.
- fe496d2: `vercel whoami --json` now includes your role in each team: `role` on every entry of `teams` and on the active `team`. It is your primary team role, with the value the API uses, such as `OWNER`, `MEMBER`, or `DEVELOPER`. It is `null` when Vercel sends no membership, as for a token that acts as an app, with no user.
- Updated dependencies [4a4ac86]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
  - @vercel/build-utils@15.4.0

## 3.0.39

### Patch Changes

- 6a06858: Add `vercel billing overview` to show a team's plan, status, billing cycle, balance due, and overdue invoices, including JSON output. Without access to invoices, it shows the plan and warns instead of failing.
- e0f6b91: Show a 2FA reminder after `deploy`, `login`, and `logout` (and any command on first run) for users without 2FA. At most once every 7 days. Skipped in CI and with `--json`.
- Updated dependencies [53e288c]
- Updated dependencies [e0f6b91]
  - @vercel/cli-config@0.4.0

## 3.0.38

### Patch Changes

- Updated dependencies [2998e1c]
  - @vercel/cli-config@0.3.8

## 3.0.37

### Patch Changes

- Updated dependencies [a995013]
- Updated dependencies [e29c83e]
- Updated dependencies [1942e01]
- Updated dependencies [e9320e2]
- Updated dependencies [ffeca14]
- Updated dependencies [a7f771b]
  - @vercel/build-utils@15.3.0
  - @vercel/cli-config@0.3.7

## 3.0.36

### Patch Changes

- Updated dependencies [a07e547]
  - @vercel/cli-config@0.3.6

## 3.0.35

### Patch Changes

- Updated dependencies [8e49a01]
  - @vercel/build-utils@15.2.1

## 3.0.34

### Patch Changes

- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [cd2647b]
  - @vercel/cli-config@0.3.5
  - @vercel/build-utils@15.2.0

## 3.0.33

### Patch Changes

- Updated dependencies [1a8615b]
- Updated dependencies [11a7991]
  - @vercel/routing-utils@6.6.1
  - @vercel/build-utils@15.1.1

## 3.0.32

### Patch Changes

- Updated dependencies [5f55ccc]
- Updated dependencies [bcdc735]
- Updated dependencies [d0629bd]
  - @vercel/build-utils@15.1.0
  - @vercel/cli-config@0.3.4

## 3.0.31

### Patch Changes

- Updated dependencies [2f0edaf]
  - @vercel/build-utils@15.0.2

## 3.0.30

### Patch Changes

- Updated dependencies [1a379a3]
  - @vercel/build-utils@15.0.1

## 3.0.29

### Patch Changes

- Updated dependencies [b0e01f5]
- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
  - @vercel/cli-config@0.3.3
  - @vercel/build-utils@15.0.0

## 3.0.28

### Patch Changes

- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
- Updated dependencies [637c7b9]
  - @vercel/build-utils@14.23.0
  - @vercel/cli-config@0.3.2

## 3.0.27

### Patch Changes

- e8d5551: Resume many paused projects at once, and find them with `vercel project list --paused`.

  - `vercel project resume --all` resumes every paused project in the team, and `vercel project resume <project> <project> ...` resumes the projects you name. Before resuming more than one project (or anything with `--all`), they show what they'll resume and ask once. Without a terminal they need `--yes`, and `--all --yes` also needs the team named with `--scope` or `VERCEL_ORG_ID`. Otherwise they return `confirmation_required` or `missing_scope` (exit 2) with the command to run.
  - Projects that aren't paused are skipped. A failure doesn't stop the rest: the command reports each failed project, prints a retry command, and exits 1. `--json` prints `{ "results", "summary" }`.
  - `vercel project list --paused` shows only paused projects, and the table has a new `Status` column. `--json` output now includes `paused` for every project.

- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
  - @vercel/build-utils@14.22.0

## 3.0.26

### Patch Changes

- Updated dependencies [bb42e81]
  - @vercel/build-utils@14.21.3

## 3.0.25

### Patch Changes

- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2

## 3.0.24

### Patch Changes

- dad675d: Warn when `vercel redeploy` targets a prebuilt deployment, since the redeploy reuses the prebuilt output and does not pick up the latest environment variables or project settings.
- Updated dependencies [1336097]
  - @vercel/build-utils@14.21.1

## 3.0.23

### Patch Changes

- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
  - @vercel/build-utils@14.21.0

## 3.0.22

### Patch Changes

- Updated dependencies [42cc083]
  - @vercel/build-utils@14.20.1

## 3.0.21

### Patch Changes

- Updated dependencies [e041037]
  - @vercel/build-utils@14.20.0

## 3.0.20

### Patch Changes

- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0

## 3.0.19

### Patch Changes

- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [8ac5320]
  - @vercel/build-utils@14.18.0

## 3.0.18

### Patch Changes

- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0

## 3.0.17

### Patch Changes

- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0

## 3.0.16

### Patch Changes

- Updated dependencies [a7ef28c]
- Updated dependencies [85cfdc3]
  - @vercel/build-utils@14.15.0
  - @vercel/cli-config@0.3.1

## 3.0.15

### Patch Changes

- Updated dependencies [deb48cd]
  - @vercel/build-utils@14.14.0

## 3.0.14

### Patch Changes

- Updated dependencies [ff3d2f7]
  - @vercel/build-utils@14.13.2

## 3.0.13

### Patch Changes

- Updated dependencies [5082546]
  - @vercel/build-utils@14.13.1

## 3.0.12

### Patch Changes

- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0

## 3.0.11

### Patch Changes

- 693a289: Accept `BLOCKED` in `vercel list --status`, show blocked deployments as `Blocked` instead of `UNKNOWN` in `vercel list` and `vercel inspect`, and include `readyStateReason` in `vercel inspect` output when the API provides it.

## 3.0.10

### Patch Changes

- 1cfef7b: Add the existing optional `planIteration` and subscription-period fields to the billing type.
- Updated dependencies [6e68e60]
  - @vercel/build-utils@14.12.0

## 3.0.9

### Patch Changes

- Updated dependencies [888f59e]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0

## 3.0.8

### Patch Changes

- Updated dependencies [53a6086]
  - @vercel/build-utils@14.10.2

## 3.0.7

### Patch Changes

- Updated dependencies [c610f14]
  - @vercel/cli-config@0.3.0

## 3.0.6

### Patch Changes

- Updated dependencies [[`16b38a92574695f9961c7cc00cf631fe434c26c8`](https://github.com/vercel/vercel/commit/16b38a92574695f9961c7cc00cf631fe434c26c8)]:
  - @vercel/routing-utils@5.0.1

## 3.0.5

### Patch Changes

- Updated dependencies [[`745404610a836fa6c2068c5c192d2f3e8b86918f`](https://github.com/vercel/vercel/commit/745404610a836fa6c2068c5c192d2f3e8b86918f), [`3a5507fd1459c77b4491f1c9c3a64ad42e4ff009`](https://github.com/vercel/vercel/commit/3a5507fd1459c77b4491f1c9c3a64ad42e4ff009)]:
  - @vercel/build-utils@9.1.0

## 3.0.4

### Patch Changes

- Updated dependencies [[`e570a1660c2b18a41d8c3985e645a175a44a5ea4`](https://github.com/vercel/vercel/commit/e570a1660c2b18a41d8c3985e645a175a44a5ea4)]:
  - @vercel/build-utils@9.0.1

## 3.0.3

### Patch Changes

- Updated dependencies [[`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da), [`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da), [`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da)]:
  - @vercel/build-utils@9.0.0

## 3.0.2

### Patch Changes

- Updated dependencies [[`f031084df97745754da800a8c23a29ae2d58e1e8`](https://github.com/vercel/vercel/commit/f031084df97745754da800a8c23a29ae2d58e1e8)]:
  - @vercel/routing-utils@5.0.0

## 3.0.1

### Patch Changes

- Updated dependencies [[`7c3114ff8a1bdf0933c008a83e46c3d8f6dfcf7d`](https://github.com/vercel/vercel/commit/7c3114ff8a1bdf0933c008a83e46c3d8f6dfcf7d), [`0c4ce9cfbf0c6d3108656584d56fa501e3efe15e`](https://github.com/vercel/vercel/commit/0c4ce9cfbf0c6d3108656584d56fa501e3efe15e)]:
  - @vercel/build-utils@8.8.0
  - @vercel/routing-utils@4.0.0

## 3.0.0

### Major Changes

- [cli] remove name from CustomEnvironment type ([#12709](https://github.com/vercel/vercel/pull/12709))

### Patch Changes

- Updated dependencies [[`a35f77e5dddc4faa6c4492b2b3c6971e7200749e`](https://github.com/vercel/vercel/commit/a35f77e5dddc4faa6c4492b2b3c6971e7200749e)]:
  - @vercel/build-utils@8.7.0

## 2.0.18

### Patch Changes

- Updated dependencies [[`d5474ec05886abfb2fc5dd69c54072a7c34498b5`](https://github.com/vercel/vercel/commit/d5474ec05886abfb2fc5dd69c54072a7c34498b5)]:
  - @vercel/build-utils@8.6.0

## 2.0.17

### Patch Changes

- Updated dependencies [[`a97f3f13ea3f27fd143e7692544bbd4919771a7a`](https://github.com/vercel/vercel/commit/a97f3f13ea3f27fd143e7692544bbd4919771a7a)]:
  - @vercel/build-utils@8.5.0

## 2.0.16

### Patch Changes

- Updated dependencies [[`5a6605bbd99c3b4c3f06fc315dd3978fe7801d00`](https://github.com/vercel/vercel/commit/5a6605bbd99c3b4c3f06fc315dd3978fe7801d00)]:
  - @vercel/build-utils@8.4.12

## 2.0.15

### Patch Changes

- Updated dependencies [[`d01c6b98d6f5f2718b69edec71b4aec40822bfe6`](https://github.com/vercel/vercel/commit/d01c6b98d6f5f2718b69edec71b4aec40822bfe6), [`3a2c2529c642cc2efc11d08a18f2da2ff423b15f`](https://github.com/vercel/vercel/commit/3a2c2529c642cc2efc11d08a18f2da2ff423b15f)]:
  - @vercel/build-utils@8.4.11

## 2.0.14

### Patch Changes

- Updated dependencies [[`6bc94805af7550967ca675194b5b956284da8797`](https://github.com/vercel/vercel/commit/6bc94805af7550967ca675194b5b956284da8797)]:
  - @vercel/build-utils@8.4.10

## 2.0.13

### Patch Changes

- Updated dependencies [[`dfad4af5c65a565e0afe28731d3918d03d5085b2`](https://github.com/vercel/vercel/commit/dfad4af5c65a565e0afe28731d3918d03d5085b2)]:
  - @vercel/build-utils@8.4.9

## 2.0.12

### Patch Changes

- Updated dependencies [[`226028a8f205a4f795ce8dfdeffc0265cca8d9e2`](https://github.com/vercel/vercel/commit/226028a8f205a4f795ce8dfdeffc0265cca8d9e2)]:
  - @vercel/build-utils@8.4.8

## 2.0.11

### Patch Changes

- Updated dependencies [[`a6227a56d7feec77b5355d2cd5fc07f151021d73`](https://github.com/vercel/vercel/commit/a6227a56d7feec77b5355d2cd5fc07f151021d73), [`e312d610177b28cf1592b18ca85b8d4e088ffc05`](https://github.com/vercel/vercel/commit/e312d610177b28cf1592b18ca85b8d4e088ffc05)]:
  - @vercel/build-utils@8.4.7

## 2.0.10

### Patch Changes

- Add a command for enabling and disabling telemetry. Telemetry collection is not currently enabled and when it is, will be a major version bump for the CLI. ([#12207](https://github.com/vercel/vercel/pull/12207))

- Updated dependencies [[`5431ffd5de6a572f247e63f737576b4a04884f7b`](https://github.com/vercel/vercel/commit/5431ffd5de6a572f247e63f737576b4a04884f7b)]:
  - @vercel/build-utils@8.4.6

## 2.0.9

### Patch Changes

- Updated dependencies [[`62f434a79fe25009e63fcaefda0abe283c590f58`](https://github.com/vercel/vercel/commit/62f434a79fe25009e63fcaefda0abe283c590f58)]:
  - @vercel/build-utils@8.4.5

## 2.0.8

### Patch Changes

- Updated dependencies [[`2dab096e952c25521bac2537039ed7ca15675095`](https://github.com/vercel/vercel/commit/2dab096e952c25521bac2537039ed7ca15675095)]:
  - @vercel/build-utils@8.4.4

## 2.0.7

### Patch Changes

- Updated dependencies [[`f1904566e5c24919425fc2b6c8c84f25f3478e74`](https://github.com/vercel/vercel/commit/f1904566e5c24919425fc2b6c8c84f25f3478e74)]:
  - @vercel/build-utils@8.4.3

## 2.0.6

### Patch Changes

- Updated dependencies [[`8e90f4156`](https://github.com/vercel/vercel/commit/8e90f415663226411ee6f294e30331a95806e53e)]:
  - @vercel/build-utils@8.4.2

## 2.0.5

### Patch Changes

- Updated dependencies [[`04e15410f`](https://github.com/vercel/vercel/commit/04e15410f09453c528c133d1432fd8b183c5097c)]:
  - @vercel/build-utils@8.4.1

## 2.0.4

### Patch Changes

- Updated dependencies [[`49c95b77a`](https://github.com/vercel/vercel/commit/49c95b77a2cea23c6f98c5e084dbe35d081b40bc)]:
  - @vercel/build-utils@8.4.0

## 2.0.3

### Patch Changes

- Updated dependencies [[`40b7ee0d2`](https://github.com/vercel/vercel/commit/40b7ee0d297c212961279639d9c73d4fed2312f8), [`78a3be23e`](https://github.com/vercel/vercel/commit/78a3be23edff1e59a09a75a8adc2013a5a53fb1d)]:
  - @vercel/build-utils@8.3.9

## 2.0.2

### Patch Changes

- Updated dependencies [[`06337ed0b`](https://github.com/vercel/vercel/commit/06337ed0bb1ab4becd1554642c162c75bdcc91c2), [`2fc9e6d81`](https://github.com/vercel/vercel/commit/2fc9e6d8104a3d6308873ef8dafa27c32f0b97be)]:
  - @vercel/build-utils@8.3.8

## 2.0.1

### Patch Changes

- Updated dependencies [[`c6d469595`](https://github.com/vercel/vercel/commit/c6d469595372d53398c3f2eb35b644a22c56e4f6)]:
  - @vercel/build-utils@8.3.7

## 2.0.0

### Major Changes

- Remove defunct `secrets` command ([#11659](https://github.com/vercel/vercel/pull/11659))

## 1.0.46

### Patch Changes

- Display custom environments in `vc env ls` ([#11912](https://github.com/vercel/vercel/pull/11912))

## 1.0.45

### Patch Changes

- Updated dependencies [[`bec80e76a`](https://github.com/vercel/vercel/commit/bec80e76afe546072d4138f3ed3d6eda56d3f370)]:
  - @vercel/build-utils@8.3.6

## 1.0.44

### Patch Changes

- Updated dependencies [[`9d9b2fee6`](https://github.com/vercel/vercel/commit/9d9b2fee64b5638a313366ccb3eb2e0b337b4750)]:
  - @vercel/build-utils@8.3.5

## 1.0.43

### Patch Changes

- Updated dependencies [[`ae2bdab65`](https://github.com/vercel/vercel/commit/ae2bdab6544d76687785b40eded0a40e3ea477ff)]:
  - @vercel/build-utils@8.3.4

## 1.0.42

### Patch Changes

- Updated dependencies [[`9290c57b8`](https://github.com/vercel/vercel/commit/9290c57b83cc45a428e4ce96dd4402f97ec7f821)]:
  - @vercel/build-utils@8.3.3

## 1.0.41

### Patch Changes

- Updated dependencies [[`3eb40c8c2`](https://github.com/vercel/vercel/commit/3eb40c8c2d205ff3c237774eb0b63135c9298d5d)]:
  - @vercel/build-utils@8.3.2

## 1.0.40

### Patch Changes

- Updated dependencies [[`fc82c3dac`](https://github.com/vercel/vercel/commit/fc82c3dac762c38ee74d6586c9bfe2f402b3fe57)]:
  - @vercel/build-utils@8.3.1

## 1.0.39

### Patch Changes

- Updated dependencies [[`394eddb2a`](https://github.com/vercel/vercel/commit/394eddb2a9f4d9096315fe53f8d27a5401900e5f), [`b9d18c583`](https://github.com/vercel/vercel/commit/b9d18c5835ff16316fafb854eb6447df9c841b98)]:
  - @vercel/build-utils@8.3.0

## 1.0.38

### Patch Changes

- Updated dependencies [[`5c12ed695`](https://github.com/vercel/vercel/commit/5c12ed69500ceff6a9dc544eab0acd7af64c044a), [`21444a38e`](https://github.com/vercel/vercel/commit/21444a38e50ed680c91b0e3955f15e378eeda64b), [`06d2d860e`](https://github.com/vercel/vercel/commit/06d2d860e47aed792247bf929805b180ed6e2dab)]:
  - @vercel/build-utils@8.2.2

## 1.0.37

### Patch Changes

- Updated dependencies [[`83741a0eb`](https://github.com/vercel/vercel/commit/83741a0eb9e44457b083e8790a11eb89984e6357)]:
  - @vercel/build-utils@8.2.1

## 1.0.36

### Patch Changes

- Updated dependencies [[`d3c1267e2`](https://github.com/vercel/vercel/commit/d3c1267e24082789ea6382cf6af81dd40df288ff), [`ccd7eb1fb`](https://github.com/vercel/vercel/commit/ccd7eb1fb78f7ac9effdbe1935de3bda82c97fe3)]:
  - @vercel/build-utils@8.2.0

## 1.0.35

### Patch Changes

- Updated dependencies [[`ad6945435`](https://github.com/vercel/vercel/commit/ad69454352b519b2b0ed326f245c779530554bf2)]:
  - @vercel/build-utils@8.1.3

## 1.0.34

### Patch Changes

- Updated dependencies [[`1682ad43d`](https://github.com/vercel/vercel/commit/1682ad43d0064b22b1248a7e946746b838f00076)]:
  - @vercel/build-utils@8.1.2

## 1.0.33

### Patch Changes

- Updated dependencies [[`2f7a6ed5f`](https://github.com/vercel/vercel/commit/2f7a6ed5f92d454000f92247d3b6548e2064f4e6)]:
  - @vercel/build-utils@8.1.1

## 1.0.32

### Patch Changes

- Updated dependencies [[`5014b1e82`](https://github.com/vercel/vercel/commit/5014b1e82a46181baeb727ffe6d14000b6a4b1d7)]:
  - @vercel/build-utils@8.1.0

## 1.0.31

### Patch Changes

- Updated dependencies [[`15475c8a2`](https://github.com/vercel/vercel/commit/15475c8a2c303a1dd189ba24044fac750280dd2e), [`21f5e7375`](https://github.com/vercel/vercel/commit/21f5e7375e4cb4ceed98ab56486d09a85fa3894d)]:
  - @vercel/build-utils@8.0.0

## 1.0.30

### Patch Changes

- Updated dependencies [[`2826563ff`](https://github.com/vercel/vercel/commit/2826563ffab7ab01d3c85def2cad8c4041cd88b1)]:
  - @vercel/build-utils@7.12.0

## 1.0.29

### Patch Changes

- Updated dependencies [[`73b112b1f`](https://github.com/vercel/vercel/commit/73b112b1f74480e1bb941e1b754105fc7dace401)]:
  - @vercel/build-utils@7.11.0

## 1.0.28

### Patch Changes

- Updated dependencies [[`1825b58df`](https://github.com/vercel/vercel/commit/1825b58df8d783e79f0addf262618f422246f4b3)]:
  - @vercel/build-utils@7.10.0

## 1.0.27

### Patch Changes

- Updated dependencies [[`11218a179`](https://github.com/vercel/vercel/commit/11218a179870a5420c5a6ff720cd4aec4f7e1c5e)]:
  - @vercel/build-utils@7.9.1

## 1.0.26

### Patch Changes

- Updated dependencies [[`8ea93839c`](https://github.com/vercel/vercel/commit/8ea93839ccc70816f3ece9d7cfdb857aa7a4b015)]:
  - @vercel/build-utils@7.9.0

## 1.0.25

### Patch Changes

- Updated dependencies [[`908e7837d`](https://github.com/vercel/vercel/commit/908e7837d55bc02e708f402c700e00208415e954), [`5e3656ec1`](https://github.com/vercel/vercel/commit/5e3656ec1b3f0561091636582715ba09ddd8cb2d)]:
  - @vercel/build-utils@7.8.0

## 1.0.24

### Patch Changes

- Updated dependencies [[`37b193c84`](https://github.com/vercel/vercel/commit/37b193c845d8b63d93bb0017fbc1a6a35306ef1f)]:
  - @vercel/build-utils@7.7.1

## 1.0.23

### Patch Changes

- Updated dependencies [[`24c3dd282`](https://github.com/vercel/vercel/commit/24c3dd282d7714cd63d2b94fb94745c45fdc79ab)]:
  - @vercel/build-utils@7.7.0

## 1.0.22

### Patch Changes

- Updated dependencies [[`b6ed28b9b`](https://github.com/vercel/vercel/commit/b6ed28b9b1712f882c93fe053b70d3eb1df21819), [`8ba0ce932`](https://github.com/vercel/vercel/commit/8ba0ce932434c6295fedb5307bee59a804b7e6a8), [`0d034b682`](https://github.com/vercel/vercel/commit/0d034b6820c0f3252949c0ffc483048c5aac7f04), [`abaa700ce`](https://github.com/vercel/vercel/commit/abaa700cea44c723cfc851baa2dfe9e1ae2e8a5c)]:
  - @vercel/build-utils@7.6.0

## 1.0.21

### Patch Changes

- Updated dependencies [[`cdddb33ad`](https://github.com/vercel/vercel/commit/cdddb33ad49f6080c49f4fff3767e6111acd0bbe)]:
  - @vercel/build-utils@7.5.1

## 1.0.20

### Patch Changes

- Updated dependencies [[`98040ec24`](https://github.com/vercel/vercel/commit/98040ec24e1ee585865d11eb216b6525d39d209e)]:
  - @vercel/build-utils@7.5.0

## 1.0.19

### Patch Changes

- Updated dependencies [[`67fa2f3dd`](https://github.com/vercel/vercel/commit/67fa2f3dd6a6d5a3504b7f9081e56deff7b36eab)]:
  - @vercel/build-utils@7.4.1

## 1.0.18

### Patch Changes

- Updated dependencies [[`4d63d9e95`](https://github.com/vercel/vercel/commit/4d63d9e954549d811063d259250d1865b7de2ba1)]:
  - @vercel/build-utils@7.4.0

## 1.0.17

### Patch Changes

- Updated dependencies [[`dfe47f6e6`](https://github.com/vercel/vercel/commit/dfe47f6e6c1d395ae24d802f4b7c98e39b9f90f4)]:
  - @vercel/build-utils@7.3.0

## 1.0.16

### Patch Changes

- Updated dependencies [[`88da7463c`](https://github.com/vercel/vercel/commit/88da7463ce12df91d49fbde85cb617030d55f558)]:
  - @vercel/build-utils@7.2.5

## 1.0.15

### Patch Changes

- Updated dependencies [[`65dec5b7e`](https://github.com/vercel/vercel/commit/65dec5b7e752f4da8fe0ffdb25215170453f6f8b)]:
  - @vercel/build-utils@7.2.4

## 1.0.14

### Patch Changes

- Updated dependencies [[`0861dc8fb`](https://github.com/vercel/vercel/commit/0861dc8fbcea1037626b00664a4b6c22f1b0a7ed)]:
  - @vercel/build-utils@7.2.3

## 1.0.13

### Patch Changes

- Updated dependencies [[`9e9fac019`](https://github.com/vercel/vercel/commit/9e9fac0191cb1428ac9e5479c3d5c8afd7b7d357)]:
  - @vercel/routing-utils@3.1.0

## 1.0.12

### Patch Changes

- Updated dependencies [[`2f5b0aeeb`](https://github.com/vercel/vercel/commit/2f5b0aeeb183ed3ea8cbc68cb3bc3c949c486ada)]:
  - @vercel/build-utils@7.2.2

## 1.0.11

### Patch Changes

- Updated dependencies [[`decdf27fb`](https://github.com/vercel/vercel/commit/decdf27fb5ca914fe50a9320c4fd50ef79d2fbb3)]:
  - @vercel/build-utils@7.2.1

## 1.0.10

### Patch Changes

- Updated dependencies [[`50e04dd85`](https://github.com/vercel/vercel/commit/50e04dd8584664c842a86c15d92d654f4ea8dcbb), [`45b73c7e8`](https://github.com/vercel/vercel/commit/45b73c7e86458564dc0bab007f6f6365c4c4ab5d), [`d8bc570f6`](https://github.com/vercel/vercel/commit/d8bc570f604950d97156d4f33c8accecf3b3b28f)]:
  - @vercel/build-utils@7.2.0

## 1.0.9

### Patch Changes

- Updated dependencies [[`5609a1187`](https://github.com/vercel/vercel/commit/5609a1187be9d6cf8d5f16825690c5ea72f17dc5), [`1b4de4a98`](https://github.com/vercel/vercel/commit/1b4de4a986f7a612aac834ebae3ec7bb9e9b8cf8)]:
  - @vercel/build-utils@7.1.1

## 1.0.8

### Patch Changes

- Updated dependencies [[`9e3827c78`](https://github.com/vercel/vercel/commit/9e3827c785e1bc45f2bed421132167381481770f)]:
  - @vercel/build-utils@7.1.0

## 1.0.7

### Patch Changes

- Updated dependencies [[`37f5c6270`](https://github.com/vercel/vercel/commit/37f5c6270058336072ca733673ea72dd6c56bd6a)]:
  - @vercel/build-utils@7.0.0
  - @vercel/routing-utils@3.0.0

## 1.0.6

### Patch Changes

- Updated dependencies [[`a8ecf40d6`](https://github.com/vercel/vercel/commit/a8ecf40d6f50e2fc8b13b02c8ef50b3dcafad3a6)]:
  - @vercel/build-utils@6.8.3

## 1.0.5

### Patch Changes

- Updated dependencies [[`0750517af`](https://github.com/vercel/vercel/commit/0750517af99aea41410d4f1f772ce427699554e7)]:
  - @vercel/build-utils@6.8.2

## 1.0.4

### Patch Changes

- Updated dependencies [[`7021279b2`](https://github.com/vercel/vercel/commit/7021279b284f314a4d1bdbb4306b4c22291efa08), [`718bbd365`](https://github.com/vercel/vercel/commit/718bbd365a50271a980bdca231ca801a0eead32b)]:
  - @vercel/build-utils@6.8.1
  - @vercel-internals/constants@1.0.4

## 1.0.3

### Patch Changes

- Updated dependencies [[`346892210`](https://github.com/vercel/vercel/commit/3468922108f411482a72acd0331f0f2ee52a6d4c)]:
  - @vercel/build-utils@6.8.0
  - @vercel-internals/constants@1.0.3

## 1.0.2

### Patch Changes

- Updated dependencies [[`cd35071f6`](https://github.com/vercel/vercel/commit/cd35071f609d615d47bc04634c123b33768436cb)]:
  - @vercel/build-utils@6.7.5
  - @vercel-internals/constants@1.0.2

## 1.0.1

### Patch Changes

- Updated dependencies [[`c7bcea408`](https://github.com/vercel/vercel/commit/c7bcea408131df2d65338e50ce319a6d8e4a8a82)]:
  - @vercel/build-utils@6.7.4
  - @vercel-internals/constants@1.0.1
