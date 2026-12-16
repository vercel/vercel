# Go proxy container preview

Use this fixture for a manual preview on a Fluid Compute project that routes
middleware through Lua. Pin both the Next.js builder and the
[companion build container](https://github.com/vercel/api/pull/117002).

`next` is pinned to a preview build of the Next.js canary commit that includes
[vercel/next.js#102806](https://github.com/vercel/next.js/pull/102806) and
[vercel/next.js#102830](https://github.com/vercel/next.js/pull/102830). Replace it
with the first release that has both. Without #102806, Next.js attaches Node.js
files to the proxy output, and the adapter rejects a container function with
separate assets. #102830 renames the Go SDK module to `nextjs.org/go`, which
`go mod verify` accepts.

The builder always packages `proxy.go` as a container; no middleware opt-in is
required with the companion build container. The fixture starts with a registry
image; set `VERCEL_CONTAINER_OCI_LAYOUT=1` to test an OCI layout.

- `GET /from-go` should return `200`, `X-Go-Proxy: yes`, and `proxy target`.
- `GET /api/proxy-target` should return the same body without `X-Go-Proxy`.
- Verify `_middleware` was registered with `runtime: 'container'` and a matching
  request started the container on Hive without invoking Lambda.
