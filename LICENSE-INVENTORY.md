# License inventory — 2026-11-30

Scope: repository tree at `chore/fork-safety-upstream-audit-20261130` (commit `2131b8b1cc20ad0c58692dabe0e402ae131a66a8`). This is a source-tree inventory, not legal advice or a complete transitive dependency SBOM.

## Summary

- Root repository license: Apache-2.0 (`LICENSE`).
- Workspace package directories: 50; top-level `package.json` manifests: 49. (`packages/cli-go` has no root `package.json`.)
- Top-level package metadata: 47 declare `Apache-2.0`; `@vercel/config` declares `MIT`; `@vercel/cli-auth` has no `license` field.
- Example groups: 60; example `package.json` manifests: 52.
- Example manifest metadata: 6 `MIT`, 2 `ISC`, 1 `BSD-3-Clause`, 2 `UNLICENSED`, and 41 with no `license` field.
- Repository-wide tree scan: 998 `package.json` files (many are nested fixtures/test projects) and 32 files named `LICENSE`, `LICENCE`, `NOTICE`, or `COPYING`.

## Package metadata exceptions requiring review before republishing

| Package | Metadata | Finding |
| --- | --- | --- |
| `@vercel/config` | `MIT` | No package-local LICENSE file is present. Its manifest publishes only `dist`; verify the MIT grant and ensure the license text is included in any repackaged distribution. |
| `@vercel/cli-auth` | missing | No package-local LICENSE file is present. The repository root is Apache-2.0, but the published package should have an explicit, verified license declaration before reuse or republishing. |

The other 47 top-level package manifests explicitly declare `Apache-2.0`. This metadata does not replace checking bundled third-party code and notices.

## Standalone example license files

These five files are MIT-licensed notices included with example projects/themes:

- `examples/eleventy/LICENSE.md`
- `examples/hexo/themes/landscape/LICENSE`
- `examples/hugo/themes/ananke/LICENSE.md`
- `examples/redwoodjs/LICENSE`
- `examples/stencil/LICENSE`

Additional example manifest declarations:
- `MIT`: `examples/eleventy/package.json`, `examples/ember/package.json`, `examples/hugo/themes/ananke/package.json`, `examples/hugo/themes/ananke/src/package.json`, `examples/stencil/package.json`, `examples/vitepress/package.json`.
- `ISC`: `examples/h3/package.json`, `examples/mastra/package.json`.
- `BSD-3-Clause`: `examples/polymer/package.json`.
- `UNLICENSED`: `examples/nestjs/package.json`, `examples/sanity-v2/package.json`.
- The remaining 41 example manifests omit a `license` field. Do not infer that every sample or bundled template is independently Apache-2.0 solely from the repository root license.

## Complete license/notice filename inventory

The 32 matching files found by a recursive Git tree scan are:

1. `LICENSE`
2. `examples/eleventy/LICENSE.md`
3. `examples/hexo/themes/landscape/LICENSE`
4. `examples/hugo/themes/ananke/LICENSE.md`
5. `examples/redwoodjs/LICENSE`
6. `examples/stencil/LICENSE`
7. `packages/build-utils/test/fixtures/05-zero-config-gatsby/LICENSE`
8. `packages/cli/test/dev/fixtures/07-hexo-node/themes/landscape/LICENSE`
9. `packages/cli/test/dev/fixtures/08-hugo/LICENSE`
10. `packages/cli/test/dev/fixtures/08-hugo/themes/ananke/LICENSE.md`
11. `packages/cli/test/fixtures/unit/vercel-build-gatsby/LICENSE`
12. `packages/container/test/fixtures/go/03-vendor/vendor/github.com/russross/blackfriday/v2/LICENSE.txt`
13. `packages/go/test/fixtures/33-go-mod-vendor-server/vendor/github.com/russross/blackfriday/v2/LICENSE.txt`
14. `packages/remix/test/fixtures-legacy/00-pnpm/node_modules/.pnpm/debug@4.3.4/node_modules/debug/LICENSE`
15. `packages/remix/test/fixtures-legacy/00-pnpm/node_modules/.pnpm/ms@2.1.2/node_modules/ms/license.md`
16. `packages/remix/test/fixtures-vite/02-interactive-remix-routing-v2/LICENSE`
17. `packages/ruby/test/fixtures/02-cowsay-vendored/vendor/bundle/ruby/2.7.0/gems/cowsay-0.3.0/LICENSE.txt`
18. `packages/ruby/test/fixtures/04-cowsay-vendored-nested/project/vendor/bundle/ruby/2.7.0/gems/cowsay-0.3.0/LICENSE.txt`
19. `packages/static-build/test/fixtures/eleventy-2/LICENSE`
20. `packages/static-build/test/fixtures/eleventy-v0/LICENSE`
21. `packages/static-build/test/fixtures/hexo-v5/themes/landscape/LICENSE`
22. `packages/static-build/test/fixtures/hugo-v0/themes/ananke/LICENSE.md`
23. `packages/static-build/test/fixtures/stencil-v1/LICENSE`
24. `packages/static-build/test/fixtures/stencil-v4/LICENSE`
25. `packages/static-build/test/fixtures/zola-v0/themes/feather/LICENSE`
26. `python/vercel-runtime/src/vercel_runtime/_vendor/click/LICENSE.txt`
27. `python/vercel-runtime/src/vercel_runtime/_vendor/colorama/LICENSE.txt`
28. `python/vercel-runtime/src/vercel_runtime/_vendor/h11/LICENSE.txt`
29. `python/vercel-runtime/src/vercel_runtime/_vendor/markupsafe/LICENSE.txt`
30. `python/vercel-runtime/src/vercel_runtime/_vendor/uvicorn/LICENSE.md`
31. `python/vercel-runtime/src/vercel_runtime/_vendor/werkzeug/LICENSE.txt`
32. `python/vercel-runtime/src/vercel_runtime/_vendor/wsproto/LICENSE`

## Reuse guidance for OKK

- Best first candidate for isolated evaluation: `@vercel/routing-utils` (Apache-2.0, small package surface, route validation/normalization). Treat it as a Node-side library until its imports and runtime compatibility are verified; do not assume Cloudflare Worker compatibility.
- Conditional candidate for a separate Node build worker: `@vercel/fs-detectors` (Apache-2.0). It depends on `@vercel/build-utils`, framework metadata, Python analysis, and filesystem/glob tooling, so it is not a lightweight Cloudflare Worker dependency.
- Do not directly transplant `@vercel/functions` runtime helpers or the full `@vercel/build-utils` pipeline into OKK's Cloudflare Worker/D1 control plane. They are Vercel-runtime/build-system-specific; adapt ideas behind an OKK-owned interface instead.
- Do not reuse the `@vercel/config` or `@vercel/cli-auth` package distributions until the metadata exceptions above are resolved.
- Preserve all third-party notices when copying any fixture, theme, vendored library, or generated artifact. The 32-file scan does not enumerate licenses for every dependency in lockfiles or package registries.

## Validation boundary

This inventory is based on the recursive repository tree, the 49 top-level workspace manifests, and the 52 example manifests. It is not a complete review of every one of the 998 nested manifests, all lockfile-resolved dependencies, copyright ownership, or all source-level attributions. Before shipping a derived binary or republishing a package, generate a dependency SBOM and run a license scanner against the exact release artifact.
