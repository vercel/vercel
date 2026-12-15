# Go Adapter source deployment

The standard `@vercel/next` `test-e2e-builder` task discovers this fixture and
deploys its source with the candidate builder. It exercises normal Go toolchain
and module preparation, native Next.js/Turbopack compilation, Adapter outputs,
function packaging, and live requests to mixed Go and Node.js routes. No binary,
module cache, generated Adapter output, or `.vercel/output` is supplied by the
fixture. The UUID import requires dependency preparation before Turbopack's
offline compiler runs; sibling, transitive, and embedded source are checked too.

The fixture uses the npm `next@canary` release and its matching SWC compiler,
like the other Next.js builder fixtures. Go routes declare `package route` and
export method-named handlers such as `GET` and `POST`. Run the source build
and packaging flow on Linux x64 to match the deployed function runtime.

`NEXT_ENABLE_ADAPTER=1` selects the supported path. Setting
`NEXT_BUILDER_INTEGRATION=1` would select the legacy path and invalidate the test.

With the standard deployment test credentials and candidate builder configured,
run from `packages/next`:

```sh
pnpm exec vitest run --config ../../vitest.config.mts test/fixtures/00-go-adapter/index.test.js
```

`probe.cjs` is also reusable against a separately created deployment through the
deployment test harness. It asserts methods and bodies, route parameters,
original public paths and queries, proxy execution, repeated cookies, and
neighboring Node.js routing rules. Go probes use direct matching URLs;
rewrites that require a different pathname inside the Go handler are outside
this first version's scope.
The ordinary neighboring catch-all reaches Go; a colliding
`.segments/piece.segment.rsc` request retains the existing Node branch's
precedence, verified against the equivalent Node.js catch-all.
Go cache restoration is exercised independently by
`test/unit/go-prepare-integration.test.ts`, which clears caches, prepares a
dependency graph, restores `prepareCache` output, and compiles offline.

For a clean Linux x64 build using the npm canary and the current built
`@vercel/next`, run from the repository root:

```sh
node packages/next/test/go-adapter-source-build.cjs --cache-roundtrip
```

The harness builds the source into new temporary directories and reports the
resulting `.vercel/output` paths. It checks that both Go functions and Node.js
functions are packaged. The optional second round restores the actual builder's
Next.js and Go caches into another empty directory. It does not deploy.

To test an unpublished local Next.js compiler on Linux x64, copy this fixture
to a new temporary directory and use Next.js's existing `scripts/pack-next.ts
--no-js-build --deployable-tar --project <copy>` command from the producer
checkout. This stages relative package tarballs and the matching native compiler
without changing the committed fixture. Pass that copy to the harness with
`--source <copy>`. After linking the reported project directory to the test
project, its output can be deployed with `vercel deploy --prebuilt` and verified
with this fixture's probes.
