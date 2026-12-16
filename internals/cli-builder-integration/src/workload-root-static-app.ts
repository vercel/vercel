import { realpath } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { type Builder, NowBuildError } from '@vercel/build-utils';
import { isOfficialRuntime } from '@vercel/fs-detectors';

/** A daemon or command schedule, which builds an image from its `root`. */
export interface RootedWorkload {
  kind: 'daemon' | 'schedule';
  name: string;
  root: string;
}

const realpathOrSelf = (path: string) => realpath(path).catch(() => path);

/** Whether an `outputDirectory` setting names the project root. */
function isProjectRoot(outputDirectory: string): boolean {
  return posix.normalize(`${outputDirectory}/`) === './';
}

/**
 * Zero-config detection publishes the project root as static files when
 * nothing else in the project publishes them. If a daemon or command schedule
 * is rooted there, every file is that workload's source, so the project has no
 * static files to publish and the static build is dropped. An `outputDirectory`
 * that names the root is left to the publish filter, which rejects it.
 */
export async function omitStaticAppAtWorkloadRoot({
  builds,
  serviceBuilds,
  workPath,
  workloads,
  outputDirectory,
  output,
}: {
  builds: Builder[];
  /** Builds of declared or detected services, which are never dropped. */
  serviceBuilds: ReadonlySet<Builder>;
  workPath: string;
  workloads: readonly RootedWorkload[];
  outputDirectory: string | null | undefined;
  output: { log(message: string): void };
}): Promise<Builder[]> {
  const rootStaticBuilds = builds.filter(
    build =>
      !serviceBuilds.has(build) &&
      isOfficialRuntime('static', build.use) &&
      !build.config?.outputDirectory
  );
  if (rootStaticBuilds.length === 0 || workloads.length === 0) return builds;
  if (typeof outputDirectory === 'string' && isProjectRoot(outputDirectory)) {
    return builds;
  }

  const [projectRoot, ...roots] = await Promise.all([
    realpathOrSelf(workPath),
    ...workloads.map(({ root }) => realpathOrSelf(join(workPath, root))),
  ]);
  const workload = workloads.find((_, i) => roots[i] === projectRoot);
  if (!workload) return builds;

  const rootOf = `"." is the root of ${workload.kind} "${workload.name}"`;
  // Detection falls back to the project root when `outputDirectory` has no
  // files, so a configured directory got here only because it's missing.
  if (outputDirectory) {
    throw new NowBuildError({
      code: 'EMPTY_OUTPUT_DIRECTORY',
      message: `Can't publish static files: outputDirectory "${outputDirectory}" is missing or empty, and ${rootOf}. Put the static files in "${outputDirectory}", or remove outputDirectory to deploy without static files.`,
    });
  }
  output.log(
    `Not publishing static files: ${rootOf}. To publish static files, set outputDirectory to a directory that contains only static files.`
  );
  return builds.filter(build => !rootStaticBuilds.includes(build));
}
