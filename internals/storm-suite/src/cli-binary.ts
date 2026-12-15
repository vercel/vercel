import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';

// Which `vercel` the tests run: the workspace build (`vercel: workspace:*`),
// or `VERCEL_CLI_TEST_BINARY` when it's set.

/** How to spawn the CLI: `file` with `args` before the CLI's own. */
export interface CliCommand {
  readonly file: string;
  readonly args: readonly string[];
}

export interface ResolveCliDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The path of the `vercel` package's `package.json`. */
  readonly resolvePackageJson: () => string;
  readonly readFile: (path: string) => string;
  readonly exists: (path: string) => boolean;
  /** The Node binary that runs a JavaScript entry point. */
  readonly execPath: string;
}

const liveDeps: ResolveCliDeps = {
  env: process.env,
  resolvePackageJson: () =>
    createRequire(import.meta.url).resolve('vercel/package.json'),
  readFile: path => readFileSync(path, 'utf8'),
  exists: existsSync,
  execPath: process.execPath,
};

const VercelPackageJson = z.object({
  bin: z.object({ vercel: z.string() }),
});

/**
 * The CLI to run. `VERCEL_CLI_TEST_BINARY`, when set, is spawned directly.
 * Otherwise it's the workspace `vercel` package's `bin.vercel`
 * (`dist/vc.js`), run with this Node; it must have been built.
 */
export function resolveCliCommand(deps: ResolveCliDeps = liveDeps): CliCommand {
  const binary = deps.env.VERCEL_CLI_TEST_BINARY;
  if (binary) return { file: resolve(binary), args: [] };

  const packageJsonPath = deps.resolvePackageJson();
  const parsed = VercelPackageJson.safeParse(
    JSON.parse(deps.readFile(packageJsonPath))
  );
  if (!parsed.success) {
    throw new Error(
      `${packageJsonPath} has no bin.vercel: ${z.prettifyError(parsed.error)}`
    );
  }
  const entry = resolve(dirname(packageJsonPath), parsed.data.bin.vercel);
  if (!deps.exists(entry)) {
    throw new Error(
      `The vercel CLI isn't built: ${entry} is missing. Build it with \`pnpm turbo run build:package --filter=vercel\`, or set VERCEL_CLI_TEST_BINARY.`
    );
  }
  return { file: deps.execPath, args: [entry] };
}
