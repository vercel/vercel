# @vercel/cli-support

This package contains the JavaScript build of Vercel CLI. To use the CLI,
follow the [standalone installer or package manager instructions](https://vercel.com/docs/cli#installing-vercel-cli).

`vercel` runs this package on operating systems without a native binary, such
as FreeBSD. It's an optional dependency of `vercel` whose `os` field lists only
operating systems other than macOS, Linux and Windows, so package managers
don't install it there, and
`vercel` never falls back to it when a native binary can't be installed,
downloaded or started. It has no `bin` of its own.

The source lives in
[`internals/cli-core`](https://github.com/vercel/vercel/tree/main/internals/cli-core).
