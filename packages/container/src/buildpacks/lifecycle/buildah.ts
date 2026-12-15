import {
  chmodSync,
  chownSync,
  lchownSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import type { Span } from '@vercel/build-utils';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startContainerCleanup } from '../../buildah-store-cache/cleanup';
import { BuildahImageUsage } from '../../buildah-store-cache/usage';
import type { BuildahClient } from '../../clients/buildah';
import { TARGET_PLATFORM, type RegistryCredentials } from '../../engines/types';
import { createOciLayoutStagingDir } from '../../oci-layout';
import {
  DEBUG,
  debug,
  done,
  elapsed,
  isBuildContainer,
  step,
  withSpan,
} from '../../util';
import {
  describeRestore,
  describeSave,
  recordRestore,
  recordSave,
  restoreBuildpackCache,
  saveBuildpackCache,
  type BuildpackCacheRestore,
} from '../cache';
import type { BuildpackRuntime } from '../registry';
import { addBuildUser } from './build-user';
import type { LifecycleBuildParams, LifecycleOutput } from './lifecycle';
import {
  BUILD_GROUP_ID,
  BUILD_USER,
  BUILD_USER_ID,
  CACHE_MOUNT_DIR,
  CNB_PLATFORM_API,
  creatorArgs,
  creatorContainerEnv,
  creatorExportTarget,
  distributionUrls,
  fetchDistribution,
  isOciLayoutTarget,
  LAYOUT_MOUNT_DIR,
  lifecycleFailure,
  ORDER_MOUNT_DIR,
  pullRunImageLayout,
  readReportDigest,
  RunImagePullFailure,
  stageOciLayoutOutput,
  writeOrderDir,
  writePlatformEnvDir,
} from './lifecycle';

// Later service builds share the Buildah store.
async function cleanUpBuildContainer(name: string): Promise<void> {
  try {
    await startContainerCleanup(name);
  } catch (error) {
    debug(
      `could not clean up Buildah CNB container ${name}: ${(error as Error).message}`
    );
  }
}

function removeScratchDirs(dirs: readonly string[]): void {
  for (const dir of dirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      debug(`Could not remove Buildah build scratch directory ${dir}.`);
    }
  }
}

/**
 * The image ID the working container was created from. A floating tag such as
 * `ruby:3.4` may move between builds; the ID identifies the actual base.
 */
async function inspectBaseImageId(
  container: string,
  client: BuildahClient
): Promise<string> {
  const { stdout } = await client.run(
    ['inspect', '--type', 'container', container],
    { quiet: true }
  );
  const inspected = JSON.parse(stdout) as {
    FromImageID?: string;
    FromImageDigest?: string;
  };
  const id = inspected.FromImageID || inspected.FromImageDigest;
  if (!id) {
    throw new Error(
      `buildah inspect did not report the base image of ${container}.`
    );
  }
  return id;
}

/**
 * Where the private, writable CNB cache directory lives while the creator
 * runs: on the build container, the `/vercel` volume that also holds the
 * Buildah store; elsewhere, the OS temp directory.
 */
function cacheScratchParent(): string {
  if (isBuildContainer()) {
    const dir = '/vercel/.cnb';
    try {
      mkdirSync(dir, { recursive: true });
      return dir;
    } catch (error) {
      debug(
        `cannot use ${dir} for the buildpack cache: ${(error as Error).message}`
      );
    }
  }
  return tmpdir();
}

/**
 * Give the CNB user ownership of the hydrated cache tree. It holds only
 * directories and regular files copied from the durable cache, and `lchown`
 * would not follow a link even if one appeared. Directories become 0755 and
 * files 0644 so the lifecycle can rename, read, and replace them.
 */
function chownTree(root: string, uid: number, gid: number): void {
  const stat = lstatSync(root);
  if (stat.isDirectory()) {
    chmodSync(root, 0o755);
    for (const entry of readdirSync(root)) {
      chownTree(join(root, entry), uid, gid);
    }
  } else if (stat.isFile()) {
    chmodSync(root, 0o644);
  }
  lchownSync(root, uid, gid);
}

/** Carries a registry setup failure past the lifecycle failure wrapping. */
class RegistrySetupFailure extends Error {
  constructor(readonly reason: unknown) {
    super('registry setup failed');
  }
}

/** The build container runs as root, so its mount is visible to this process. */
async function addBuildUserThroughMount(
  buildContainer: string,
  client: BuildahClient
): Promise<void> {
  const { stdout } = await client.run(['mount', buildContainer], {
    quiet: true,
  });
  try {
    addBuildUser(stdout.trim());
  } finally {
    try {
      await client.run(['umount', buildContainer], { quiet: true });
    } catch (error) {
      // `buildah rm` unmounts as well, so don't hide the setup result.
      debug(
        `could not unmount Buildah CNB container ${buildContainer}: ${(error as Error).message}`
      );
    }
  }
}

async function prepareBuildContainer(
  buildContainer: string,
  buildpack: BuildpackRuntime,
  params: LifecycleBuildParams,
  client: BuildahClient
): Promise<void> {
  const start = Date.now();
  step(
    `Preparing ${buildpack.runtime} ${params.image.version} build image and Vercel buildpacks`
  );
  const usage = await BuildahImageUsage.begin();
  await client.run([
    'from',
    '--pull=always',
    '--platform',
    TARGET_PLATFORM,
    '--name',
    buildContainer,
    params.image.buildImage,
  ]);
  await usage?.record(async () => [
    await inspectBaseImageId(buildContainer, client),
  ]);
  await addBuildUserThroughMount(buildContainer, client);
  await client.run([
    'copy',
    '--chown',
    BUILD_USER,
    buildContainer,
    params.workPath,
    '/workspace',
  ]);
  done(`prepared the ${buildpack.runtime} build image in ${elapsed(start)}`);
}

async function fetchDistributionTimed(
  buildpack: BuildpackRuntime,
  cnbDir: string
): Promise<void> {
  const start = Date.now();
  step('Fetching the CNB lifecycle and buildpacks...');
  await fetchDistribution(buildpack, cnbDir);
  done(`fetched the CNB lifecycle and buildpacks in ${elapsed(start)}`);
}

async function prepareRunImageLayout(
  runImage: string,
  credentials: RegistryCredentials,
  layoutScratch: string,
  span?: Span
): Promise<void> {
  const start = Date.now();
  step('Fetching the buildpack run image');
  await pullRunImageLayout(runImage, credentials, layoutScratch, span);
  chownTree(layoutScratch, BUILD_USER_ID, BUILD_GROUP_ID);
  done(`fetched the buildpack run image in ${elapsed(start)}`);
}

interface SavedCacheCopy {
  scratch?: string;
  cacheDir?: string;
  imageId?: string;
  restored: BuildpackCacheRestore;
  durationMs: number;
}

/** Cache setup failures must not fail the build. */
async function copySavedCache(
  dir: string,
  buildContainer: string,
  containerReady: Promise<void>,
  client: BuildahClient
): Promise<SavedCacheCopy> {
  const start = Date.now();
  step('Restoring the buildpack cache');
  let scratch: string | undefined;
  try {
    scratch = mkdtempSync(join(cacheScratchParent(), 'vercel-cnb-cache-'));
    chmodSync(scratch, 0o755);
    const cacheDir = join(scratch, 'cache');
    mkdirSync(cacheDir, { mode: 0o755 });
    const imageId = containerReady.then(() =>
      inspectBaseImageId(buildContainer, client)
    );
    const restored = await restoreBuildpackCache(dir, imageId, cacheDir);
    const baseImageId = await imageId;
    debug(`buildpack cache restore took ${Date.now() - start}ms`);
    const chownStart = Date.now();
    chownTree(cacheDir, BUILD_USER_ID, BUILD_GROUP_ID);
    debug(`buildpack cache chown took ${Date.now() - chownStart}ms`);
    return {
      scratch,
      cacheDir,
      imageId: baseImageId,
      restored,
      durationMs: Date.now() - start,
    };
  } catch (error) {
    return {
      scratch,
      restored: {
        status: 'miss',
        reason: `setup_failed:${(error as Error).message.split('\n')[0]}`,
      },
      durationMs: Date.now() - start,
    };
  }
}

/**
 * Build and publish a buildpack service with buildah — the Vercel build
 * container path. The docker counterpart for local `vercel build` is
 * `buildWithLifecycleDocker`.
 */
export async function buildWithLifecycle(
  buildpack: BuildpackRuntime,
  params: LifecycleBuildParams,
  client: BuildahClient,
  span?: Span
): Promise<LifecycleOutput> {
  const urls = distributionUrls(buildpack);
  return withSpan(
    span,
    isOciLayoutTarget(params.output)
      ? 'container.buildpack.lifecycle_layout_build'
      : 'container.buildpack.lifecycle_registry_build',
    {
      'buildpack.runtime': buildpack.runtime,
      'buildpack.runtime_version': params.image.version,
      'buildpack.build_image': params.image.buildImage,
      'buildpack.run_image': params.image.runImage,
      'buildpack.lifecycle_url': urls.lifecycle,
      'buildpack.archive_url': urls.buildpacks.join(','),
      'buildpack.node_version': params.nodeToolchain?.version,
      ...(!isOciLayoutTarget(params.output) && {
        'image.ref': params.output.imageRef,
      }),
    },
    async lifecycleSpan => {
      // Randomized so concurrent service builds cannot collide.
      const suffix = `${process.pid}-${randomBytes(4).toString('hex')}`;
      const buildContainer = `vercel-cnb-${buildpack.runtime}-${suffix}`;

      const scratchDirs: string[] = [];
      let containerCleanup: Promise<void> | undefined;

      try {
        const reportDir = mkdtempSync(join(tmpdir(), 'vercel-cnb-report-'));
        scratchDirs.push(reportDir);
        const reportPath = join(reportDir, 'report.toml');
        // The creator runs as uid 1001 and writes report.toml into this mount.
        chownSync(reportDir, BUILD_USER_ID, BUILD_GROUP_ID);
        chmodSync(reportDir, 0o755);
        const cnbDir = mkdtempSync(join(tmpdir(), 'vercel-cnb-'));
        scratchDirs.push(cnbDir);
        chmodSync(cnbDir, 0o755);
        const orderDir = writeOrderDir(buildpack);
        scratchDirs.push(orderDir);
        const platformEnvDir = writePlatformEnvDir(params.buildEnv, {
          nodeHome: params.nodeToolchain?.home,
          entrypoint: params.entrypoint,
          command: params.command,
          installCommand: params.installCommand,
          buildCommand: params.buildCommand,
        });
        scratchDirs.push(platformEnvDir);
        const layoutScratch = isOciLayoutTarget(params.output)
          ? await createOciLayoutStagingDir('vercel-cnb-layout-')
          : undefined;
        if (layoutScratch) {
          scratchDirs.push(layoutScratch);
        }

        const registrySetup = params.prepareRegistry?.();
        const containerReady = (async () => {
          // VCR's authenticated-public base images require login before pulling.
          if (
            params.image.buildImage.startsWith(
              `${params.credentials.registry}/`
            )
          ) {
            await registrySetup;
          }
          await prepareBuildContainer(
            buildContainer,
            buildpack,
            params,
            client
          );
        })();
        // Wait for all setup tasks before cleaning up after a failure.
        const [registry, container, distribution, cacheCopy, runImage] =
          await Promise.allSettled([
            registrySetup,
            containerReady,
            fetchDistributionTimed(buildpack, cnbDir),
            params.cache
              ? copySavedCache(
                  params.cache.dir,
                  buildContainer,
                  containerReady,
                  client
                )
              : undefined,
            layoutScratch
              ? prepareRunImageLayout(
                  params.image.runImage,
                  params.credentials,
                  layoutScratch,
                  lifecycleSpan
                )
              : undefined,
          ]);
        const copy =
          cacheCopy.status === 'fulfilled' ? cacheCopy.value : undefined;
        if (copy?.scratch) {
          scratchDirs.push(copy.scratch);
        }
        if (registry.status === 'rejected') {
          throw new RegistrySetupFailure(registry.reason);
        }
        if (container.status === 'rejected') throw container.reason;
        if (distribution.status === 'rejected') throw distribution.reason;
        if (runImage.status === 'rejected') {
          throw new RunImagePullFailure(
            buildpack,
            params.image.runImage,
            runImage.reason
          );
        }

        const imageId = copy?.imageId;
        const cacheDir = copy?.cacheDir;
        if (copy) {
          done(describeRestore(copy.restored));
          recordRestore(lifecycleSpan, copy.restored, copy.durationMs);
        }

        const exportTarget = creatorExportTarget(
          params.output,
          params.credentials
        );
        const { envArgs: exportEnvArgs, env: lifecycleEnv } =
          creatorContainerEnv(exportTarget);

        const platformEnvMount = [
          '--volume',
          `${platformEnvDir}:/platform/env:ro`,
        ];
        const nodeToolchainMount = params.nodeToolchain
          ? [
              '--volume',
              `${params.nodeToolchain.home}:${params.nodeToolchain.home}:ro`,
            ]
          : [];
        const cacheMount = cacheDir
          ? ['--volume', `${cacheDir}:${CACHE_MOUNT_DIR}`]
          : [];
        const layoutMount = layoutScratch
          ? ['--volume', `${layoutScratch}:${LAYOUT_MOUNT_DIR}`]
          : [];

        const buildStart = Date.now();
        step(
          isOciLayoutTarget(params.output)
            ? `Building image via Vercel ${buildpack.runtime} buildpacks`
            : `Building and publishing ${params.output.imageRef} via Vercel ${buildpack.runtime} buildpacks`
        );
        await client.run(
          [
            'run',
            '--network',
            'host',
            '--user',
            BUILD_USER,
            '--env',
            'HOME=/home/cnb',
            '--env',
            `CNB_USER_ID=${BUILD_USER_ID}`,
            '--env',
            `CNB_GROUP_ID=${BUILD_GROUP_ID}`,
            '--env',
            `CNB_PLATFORM_API=${CNB_PLATFORM_API}`,
            ...exportEnvArgs,
            '--volume',
            `${cnbDir}:/cnb:ro`,
            '--volume',
            `${reportDir}:/platform-output`,
            '--volume',
            `${orderDir}:${ORDER_MOUNT_DIR}:ro`,
            ...nodeToolchainMount,
            ...platformEnvMount,
            ...cacheMount,
            ...layoutMount,
            buildContainer,
            '--',
            '/cnb/lifecycle/creator',
            ...creatorArgs(params.image, exportTarget, {
              cacheDir: cacheDir ? CACHE_MOUNT_DIR : undefined,
              debug: DEBUG,
              parallelExport: true,
            }),
          ],
          { env: lifecycleEnv }
        );
        // The report, layout, and cache are host directories, so the container
        // is done once the creator exits.
        containerCleanup = cleanUpBuildContainer(buildContainer);

        let output: LifecycleOutput;
        if (isOciLayoutTarget(params.output)) {
          output = await stageOciLayoutOutput(
            layoutScratch!,
            buildStart,
            lifecycleSpan
          );
        } else {
          const digest = readReportDigest(readFileSync(reportPath, 'utf8'));
          if (!digest) {
            throw new Error(
              `${buildpack.runtime} buildpack lifecycle did not report a digest.`
            );
          }
          done(`built and published ${params.output.imageRef}@${digest}`);
          lifecycleSpan?.setAttributes({ 'image.digest': digest });
          output = { kind: 'registry', digest };
        }

        if (params.cache && imageId && cacheDir) {
          const saveStart = Date.now();
          const save = await saveBuildpackCache(
            params.cache.dir,
            imageId,
            cacheDir
          );
          done(`${describeSave(save)} in ${elapsed(saveStart)}`);
          recordSave(lifecycleSpan, save, Date.now() - saveStart);
        }

        return output;
      } catch (error) {
        if (error instanceof RegistrySetupFailure) throw error.reason;
        if (error instanceof RunImagePullFailure) throw error;
        throw lifecycleFailure(error, {
          buildpack,
          via: 'lifecycle/creator',
          buildImage: params.image.buildImage,
          workPath: params.workPath,
          span: lifecycleSpan,
        });
      } finally {
        containerCleanup ??= cleanUpBuildContainer(buildContainer);
        removeScratchDirs(scratchDirs);
        await containerCleanup;
      }
    }
  );
}
