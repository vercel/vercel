import { traceOperation, type TraceContext } from '../telemetry/trace-context';
import type { FunctionOutput } from './prepare-functions';
import { Lambda } from '@vercel/build-utils';
import Sema from 'async-sema';
import {
  assertInside,
  type BuildOutputValidation,
  validateBuildOutput,
} from './validate-build-output';
import { basename, dirname, join, relative, sep } from 'node:path';
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  readdir,
  realpath,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';

interface Params {
  trace?: TraceContext;
  destination: string;
  directory: string;
  functions: readonly Pick<FunctionOutput, 'directory'>[];
  manifest: Record<string, unknown>;
  outputDir: string;
  repoRootPath?: string;
  /**
   * The validation of the same build output tree, from the function step.
   * Describe writes nothing to that tree between the two steps, and the copy
   * checks each entry again. Without it, or if it is for another tree, this
   * step validates the tree itself.
   */
  validation?: BuildOutputValidation;
}

/** Function configs that the rewrite step writes at the same time. */
const REWRITE_CONCURRENCY = 32;

export async function prepareContinuation(params: Params) {
  const {
    directory,
    outputDir,
    destination,
    manifest,
    repoRootPath = directory,
  } = params;

  const tree = { directory, outputDir, repoRootPath };
  const validateSource = params.validation?.covers(tree)
    ? params.validation
    : await traceOperation(
        params.trace,
        'vc.cli.describe.validate_continuation',
        () => validateBuildOutput(tree)
      );
  // The root that the validation checked. A new `realpath(outputDir)` here
  // follows a link that replaced the output directory after the validation.
  const { outputRoot } = validateSource;
  const functionDirectories = new Set(params.functions.map(fn => fn.directory));
  const functionAliases: { path: string; target: string }[] = [];
  await traceOperation(params.trace, 'vc.cli.describe.copy_continuation', () =>
    cp(outputDir, destination, {
      recursive: true,
      dereference: true,
      filter: async (path, target) => {
        const rel = relative(outputDir, path);
        if (
          basename(path) !== '.vc-config.json' &&
          rel
            .split(sep)
            .slice(0, -1)
            .some(segment => segment.endsWith('.func'))
        ) {
          return false;
        }
        // The copy follows links, and the validation can be from the function
        // step, before the ZIPs and the API calls. Check each entry again at
        // the copy.
        const resolved = await realpath(path);
        assertInside(outputRoot, resolved);
        if (
          functionDirectories.has(rel) &&
          (await lstat(path)).isSymbolicLink()
        ) {
          functionAliases.push({
            path: target,
            target: join(destination, relative(outputRoot, resolved)),
          });
          return false;
        }
        return true;
      },
    })
  );

  // Function aliases must share one Lambda in the Build Container. Rebase links
  // into the continuation so they remain valid after the original output moves.
  for (const { path, target } of functionAliases) {
    await mkdir(dirname(path), { recursive: true });
    await symlink(relative(dirname(path), target), path);
  }

  await traceOperation(params.trace, 'vc.cli.describe.write_manifest', () =>
    writeFile(join(destination, 'provision.json'), JSON.stringify(manifest))
  );

  const manifests = new Set(
    await traceOperation(
      params.trace,
      'vc.cli.describe.package_manifests',
      () => packageManifests(directory)
    )
  );
  if (repoRootPath !== directory) {
    for (const path of await traceOperation(
      params.trace,
      'vc.cli.describe.package_manifests',
      () => packageManifests(repoRootPath)
    ))
      manifests.add(path);
  }

  const [firstFunction] = functionDirectories;
  if (firstFunction === undefined) return;

  // One span for all functions. A span for each function spends the trace
  // budget of a large build.
  await traceOperation(
    params.trace,
    'vc.cli.describe.rewrite_function',
    async () => {
      // The validation parsed each config, so read nothing again. Collect the
      // package manifests in function order, then write the configs.
      const writes: [path: string, data: string][] = [];
      for (const directory of functionDirectories) {
        const { config, packageSources } =
          await validateSource.functionConfig(directory);
        for (const source of packageSources) manifests.add(source);
        const lambda = new Lambda({
          ...config,
          files: {},
        } as ConstructorParameters<typeof Lambda>[0]);
        writes.push([
          join(destination, directory, '.vc-config.json'),
          JSON.stringify({ ...config, architecture: lambda.architecture }),
        ]);
      }
      const sema = new Sema(REWRITE_CONCURRENCY);
      // Wait for every write before a failure leaves this step. A write that
      // still runs breaks the removal of the staging directory.
      const results = await Promise.allSettled(
        writes.map(async ([path, data]) => {
          await sema.acquire();
          try {
            await writeFile(path, data);
          } finally {
            sema.release();
          }
        })
      );
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
      }
    },
    { function_count: String(functionDirectories.size) }
  );

  // Carry only package metadata into the continuation. External filePathMap
  // references depend on the upload cwd, which differs for workspace links.
  if (manifests.size === 0) return;
  await traceOperation(
    params.trace,
    'vc.cli.describe.copy_manifest',
    async () => {
      for (const [i, path] of [...manifests].entries()) {
        const target = join(
          destination,
          firstFunction,
          '__byoc_security__',
          String(i)
        );
        await mkdir(target, { recursive: true });
        // The validation can be from the function step. Check the manifest
        // again at the copy, as the copy of the output does for each entry.
        await copyFile(
          await validateSource.recheck(path),
          join(target, 'package.json')
        );
      }
    },
    { file_count: String(manifests.size) }
  );
}

// The Build Container's dependency checks read each directory's package.json
// and its direct dependencies at node_modules/<name>/package.json, so only
// top-level packages are needed. Walking all of node_modules (including the
// pnpm store) would copy and upload thousands of unused manifests.
async function packageManifests(root: string) {
  const modules = join(root, 'node_modules');
  const names = await readdir(modules).catch(() => []);
  const packages = await Promise.all(
    names.map(async name => {
      if (name.startsWith('.')) return [];
      if (!name.startsWith('@')) return [join(modules, name)];
      const scoped = await readdir(join(modules, name)).catch(() => []);
      return scoped.map(entry => join(modules, name, entry));
    })
  );

  const found = await Promise.all(
    [root, ...packages.flat()].map(dir => {
      const path = join(dir, 'package.json');
      return stat(path).then(
        () => path,
        () => undefined
      );
    })
  );
  return found.filter((p): p is string => p !== undefined);
}
