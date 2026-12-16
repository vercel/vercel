import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Files, glob, type BuildOptions } from '@vercel/build-utils';
import { type BackendAdapter, nodeAdapter } from './adapters/index.js';
import { DEFAULT_PREBUILT_OUTPUT_DIRECTORIES } from './adapters/node.js';
import { findEntrypoint } from './find-entrypoint.js';
import {
  maybeExecBuildCommand,
  type downloadInstallAndBundle,
} from './utils.js';

/**
 * `outputDirectory` is usually the same project setting the static builder uses
 * (Vite/Webpack/etc. client output). We only reuse it for the Node lambda when we
 * find a known server entry file under that folder; otherwise we bundle from
 * source with rolldown. Errors here are swallowed so static-only output trees do
 * not fail the build.
 *
 * The entrypoint rules here come from the output directory's own
 * `package.json` (usually absent, so the default Node adapter's), not from
 * the project's adapter.
 */
async function findEntrypointInOutputDir(
  dir: string
): Promise<string | undefined> {
  try {
    return await findEntrypoint(dir);
  } catch {
    return undefined;
  }
}

/**
 * `outputDirectory` reaches the builder as `config.outputDirectory` for
 * zero-config builds (copied from project settings by `fs-detectors`), but
 * wrapper builders (e.g. `@vercel/express`) read
 * `config.projectSettings.outputDirectory` — accept both.
 */
export const getOutputDirectorySetting = (
  config: BuildOptions['config']
): string | undefined => {
  const setting =
    config.outputDirectory ?? config.projectSettings?.outputDirectory;
  return typeof setting === 'string' && setting !== '' ? setting : undefined;
};

export const maybeDoBuildCommand = async (
  args: BuildOptions,
  downloadResult: Awaited<ReturnType<typeof downloadInstallAndBundle>>,
  adapter: BackendAdapter = nodeAdapter
) => {
  const buildCommandResult = await maybeExecBuildCommand(args, downloadResult);
  const outputSetting = getOutputDirectorySetting(args.config);

  let outputDir: string | undefined;
  let entrypoint: string | undefined;
  if (buildCommandResult) {
    if (outputSetting) {
      const _outputDir = join(args.workPath, outputSetting);
      // Skip when `outputDirectory` is the project root itself (e.g. `.`):
      // globbing it would sweep in `node_modules` and break tracing. Fall back
      // to the rolldown bundle instead.
      if (resolve(_outputDir) !== resolve(args.workPath)) {
        const _entrypoint = await findEntrypointInOutputDir(_outputDir);
        if (_entrypoint) {
          outputDir = _outputDir;
          entrypoint = _entrypoint;
        }
      }
    } else {
      const outputDirectories =
        adapter.prebuilt?.outputDirectories ??
        DEFAULT_PREBUILT_OUTPUT_DIRECTORIES;
      for (const outputDirectory of outputDirectories) {
        const _outputDir = join(args.workPath, outputDirectory);
        if (existsSync(_outputDir)) {
          const _entrypoint = await findEntrypointInOutputDir(_outputDir);
          if (_entrypoint) {
            outputDir = _outputDir;
            entrypoint = _entrypoint;
            break;
          }
        }
      }
    }
  }
  const localBuildFiles = new Set<string>();
  let files: Files | undefined;
  if (outputDir && entrypoint) {
    files = await glob('**', outputDir);
    for (const file of Object.keys(files)) {
      localBuildFiles.add(join(outputDir, file));
    }
  }
  return { localBuildFiles, files, handler: entrypoint, outputDir };
};
