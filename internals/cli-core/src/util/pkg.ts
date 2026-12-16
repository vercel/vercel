import { getPackageJSON } from '@vercel-internals/get-package-json';

// The package.json nearest to this code: dist/package.json in a build (written
// by scripts/cli-package-json.mjs), or this package's own when running from
// source, as in tests. Either way the CLI is the vercel package: its name is the
// command name and what update checks and dist tags look up, never
// @vercel-internals/cli-core.
const pkg = getPackageJSON() as typeof import('../../package.json');

export default { ...pkg, name: 'vercel' };
