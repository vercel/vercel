# Go adapter producer-contract fixture

`go-adapter-build-output.test.ts` compiles this stdlib-only HTTP server to a
static Linux amd64 binary and supplies fixture Go outputs to the built adapter.
The outputs follow the experimental contract implemented by
[Next.js PR #100130](https://github.com/vercel/next.js/pull/100130). This fixture
does not test native Next.js/Turbopack `route.go` compilation.

Build `@vercel/next` and its dependencies before running the test. It runs the
shipped adapter and Go packager, with `@vercel/container` replaced so no image
is built, and checks that both Go routes and `proxy.go` are written as container
functions.

These checks are not a deployment test: they don't build or run a real image,
and don't establish platform rewrite, dynamic-route, or Node proxy
interoperability.
