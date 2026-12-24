/**
 * Go toolchain and cache helpers for other builders, such as `@vercel/next`.
 * Import from `@vercel/go/dist/toolchain`. It is built separately from the
 * Builder entry so that bundling it does not include the Go builder.
 *
 * `@vercel/next` bundles this module from source, so it is listed in
 * `BUNDLED_PUBLIC_PACKAGES` in `utils/expand-internal-changesets.mjs`, which
 * releases it whenever `@vercel/go` changes.
 */
export {
  compareGoVersions,
  createGo,
  findGoModPath,
  GoWrapper,
  localCacheDir,
  parseGoModVersion,
  selectGoVersion,
} from './go-helpers';
export type { GoVersionSource } from './go-helpers';
export { materializeGoCacheDirectory, removeGoCacheTree } from './go-cache';
