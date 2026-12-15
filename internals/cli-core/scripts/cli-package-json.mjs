// The package.json the CLI reads at runtime (src/util/pkg.ts finds the one
// nearest to its code): dist/package.json in this package's build and in
// @vercel/cli-support. It names the vercel package, so update checks, dist
// tags and telemetry see `vercel` rather than the package that ships the code.
//
// Builders are read from `builders` (src/builders/import-builders.ts) and the
// Builder runtime's version from `dependencies['@vercel/build-utils']`
// (src/builders/install-builders.ts), so the published copy carries
// @vercel/cli-support's pinned manifest. The native binary writes its own,
// with its strict pins (scripts/build-binary.mjs).

/**
 * @param {{ version: string, dependencies?: Record<string, string>, builders?: Record<string, string> }} pkg
 *   the package.json whose version, dependencies and Builders the CLI reports
 * @param {{ workspaceVersions?: Map<string, string> }} [options]
 *   resolves `workspace:` dependencies to these exact versions, as `pnpm pack`
 *   does for the published package.json
 */
export function cliPackageJson(pkg, { workspaceVersions } = {}) {
  const dependencies =
    pkg.dependencies &&
    Object.fromEntries(
      Object.entries(pkg.dependencies).map(([name, spec]) => {
        if (!workspaceVersions || !spec.startsWith('workspace:')) {
          return [name, spec];
        }
        const version = workspaceVersions.get(name);
        if (!version) {
          throw new Error(`"${name}" is not a workspace package`);
        }
        return [name, version];
      })
    );
  return {
    name: 'vercel',
    version: pkg.version,
    type: 'module',
    ...(dependencies && { dependencies }),
    ...(pkg.builders && { builders: pkg.builders }),
  };
}
