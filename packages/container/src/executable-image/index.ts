import type { Span } from '@vercel/build-utils';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BUILDPACK_IMAGES,
  buildpackImageCredentials,
} from '../buildpacks/distribution';
import {
  fetchDistribution,
  writeOrderDir,
} from '../buildpacks/lifecycle/lifecycle';
import {
  assertLinuxX64,
  type BuildUser,
  chownRecursive,
  NativeLifecycleRunner,
  PREBUILT_STATIC_GROUP,
  resolveNativeBuildUser,
  resolveStagingParent,
} from '../buildpacks/lifecycle/native';
import { VCR_REGISTRY } from '../engines/types';
import {
  type ImageOutput,
  layoutRefPath,
  moveDirectory,
  ociLayoutRequested,
  OciRegistryPuller,
  verifyOciLayout,
} from '../oci-layout';
import { ensureRepository, resolveRegistryTarget } from '../registry';
import { done, info, type run, settleAll, step, withSpan } from '../util';

export type ExecutableImage = ImageOutput;

export interface ExecutableImageBuilderOptions {
  /** Repository within the project's registry namespace, used when pushing. */
  repository: string;
  env?: NodeJS.ProcessEnv;
  span?: Span;
}

export interface BuildExecutableImageOptions {
  executablePath: string;
  /** Where to write the OCI layout when the layout flag is on. */
  layoutDir: string;
}

/** Test overrides for what `create` uses. Each defaults to the real one. */
export interface ExecutableImageBuilderDeps {
  platform?: NodeJS.Platform;
  arch?: string;
  registry?: string;
  runImage?: string;
  registryBaseUrl?: string;
  fetchImpl?: typeof fetch;
  resolveBuildUser?: () => Promise<BuildUser>;
  resolveStagingParent?: () => Promise<string>;
  fetchDistribution?: typeof fetchDistribution;
  resolveRegistryTarget?: typeof resolveRegistryTarget;
  ensureRepository?: typeof ensureRepository;
  runCommand?: typeof run;
}

interface RegistryMode {
  kind: 'registry';
  registry: string;
  token: string;
  username: string;
  fullRepository: string;
}

interface LayoutMode {
  kind: 'oci-layout';
  layoutRoot: string;
}

type BuilderMode = RegistryMode | LayoutMode;

/**
 * Packages static linux/amd64 executables as container images on `run-static`
 * using the native CNB lifecycle.
 */
export class ExecutableImageBuilder {
  private closed = false;

  private constructor(
    private readonly sharedRoot: string,
    private readonly runner: NativeLifecycleRunner,
    private readonly mode: BuilderMode,
    private readonly span?: Span
  ) {}

  /** Fetches the lifecycle and buildpack, and in layout mode pulls run-static. */
  static async create(
    options: ExecutableImageBuilderOptions,
    deps: ExecutableImageBuilderDeps = {}
  ): Promise<ExecutableImageBuilder> {
    assertLinuxX64(deps.platform, deps.arch);

    const env = options.env ?? process.env;
    const layoutMode = ociLayoutRequested(env);

    const user = await (deps.resolveBuildUser ?? resolveNativeBuildUser)();
    const stagingParent = await (
      deps.resolveStagingParent ?? resolveStagingParent
    )();
    const registry = deps.registry ?? VCR_REGISTRY;
    const runImage = deps.runImage ?? BUILDPACK_IMAGES.runStatic;
    const fetchDist = deps.fetchDistribution ?? fetchDistribution;
    const resolveTarget = deps.resolveRegistryTarget ?? resolveRegistryTarget;
    const ensureRepo = deps.ensureRepository ?? ensureRepository;

    const sharedRoot = await mkdtemp(
      join(stagingParent, 'vercel-cnb-executable-')
    );
    try {
      if (user.switchUser) {
        await chmod(sharedRoot, 0o755);
      }
      const cnbDir = join(sharedRoot, 'cnb');
      const platformDir = join(sharedRoot, 'platform');
      await mkdir(cnbDir, { mode: 0o755 });
      await mkdir(platformDir, { mode: 0o755 });
      if (user.switchUser) {
        await chmod(cnbDir, 0o755);
        await chmod(platformDir, 0o755);
      }
      const orderFile = join(
        writeOrderDir(PREBUILT_STATIC_GROUP, sharedRoot),
        'order.toml'
      );

      const target = await resolveTarget({
        repository: options.repository,
        tag: 'build',
        span: options.span,
      });

      const runner = new NativeLifecycleRunner({
        stagingParent,
        user,
        buildpack: PREBUILT_STATIC_GROUP,
        cnbDir,
        platformDir,
        orderFile,
        runImage,
        runCommand: deps.runCommand,
      });

      if (layoutMode) {
        const layoutRoot = join(sharedRoot, 'layout');
        await mkdir(layoutRoot, { mode: 0o700 });
        const runImageLayoutDir = layoutRefPath(layoutRoot, runImage);
        const puller = new OciRegistryPuller({
          credentials: buildpackImageCredentials(target),
          baseUrl: deps.registryBaseUrl,
          fetchImpl: deps.fetchImpl,
        });

        step('Fetching the CNB lifecycle, buildpacks, and run image');
        await settleAll([
          fetchDist(PREBUILT_STATIC_GROUP, cnbDir),
          puller.pullToLayout(runImage, runImageLayoutDir),
        ]);
        if (user.switchUser) {
          await chownRecursive(layoutRoot, user.uid, user.gid);
        }
        done('fetched the CNB lifecycle, buildpacks, and run image');

        return new ExecutableImageBuilder(
          sharedRoot,
          runner,
          { kind: 'oci-layout', layoutRoot },
          options.span
        );
      }

      step('Fetching the CNB lifecycle and buildpacks');
      await settleAll([
        fetchDist(PREBUILT_STATIC_GROUP, cnbDir),
        ensureRepo(
          options.repository,
          target.token,
          target.claims,
          options.span
        ),
      ]);
      done('fetched the CNB lifecycle and buildpacks');

      return new ExecutableImageBuilder(
        sharedRoot,
        runner,
        {
          kind: 'registry',
          registry,
          token: target.token,
          username: target.username,
          fullRepository: target.fullRepository,
        },
        options.span
      );
    } catch (error) {
      await rm(sharedRoot, { recursive: true, force: true });
      throw error;
    }
  }

  /** Packages one static linux/amd64 executable as an image. */
  async build(
    executable: BuildExecutableImageOptions
  ): Promise<ExecutableImage> {
    if (this.closed) {
      throw new Error('ExecutableImageBuilder has already been closed.');
    }
    const tag = `build-${randomUUID()}`;
    const mode = this.mode;

    return withSpan(
      this.span,
      'container.executable_image.build',
      {
        'buildpack.runtime': PREBUILT_STATIC_GROUP.runtime,
        'container.engine': 'native',
        'container.mode': mode.kind,
      },
      span =>
        mode.kind === 'oci-layout'
          ? this.exportLayout(mode, tag, executable, span)
          : this.push(mode, tag, executable, span)
    );
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await rm(this.sharedRoot, { recursive: true, force: true });
  }

  private async exportLayout(
    mode: LayoutMode,
    tag: string,
    executable: BuildExecutableImageOptions,
    span?: Span
  ): Promise<ExecutableImage> {
    const outputImageRef = `localhost/executable:${tag}`;
    const exportedDir = layoutRefPath(mode.layoutRoot, outputImageRef);
    try {
      step(`Exporting ${executable.layoutDir} directly with the CNB lifecycle`);
      await this.runner.runLayout({
        executablePath: executable.executablePath,
        outputImageRef,
        layoutRoot: mode.layoutRoot,
        span,
      });
      const { manifestDigest } = await verifyOciLayout(exportedDir);
      await moveDirectory(exportedDir, executable.layoutDir);
      span?.setAttributes({ 'image.digest': manifestDigest });
      info(`Image layout ${executable.layoutDir} (${manifestDigest})`);
      return {
        kind: 'oci-layout',
        directory: executable.layoutDir,
        manifestDigest,
      };
    } finally {
      await rm(exportedDir, { recursive: true, force: true });
    }
  }

  private async push(
    mode: RegistryMode,
    tag: string,
    executable: BuildExecutableImageOptions,
    span?: Span
  ): Promise<ExecutableImage> {
    const { registry, fullRepository, username, token } = mode;
    const imageRef = `${registry}/${fullRepository}:${tag}`;
    step(`Publishing ${imageRef} directly with the CNB lifecycle`);
    const digest = await this.runner.runPush({
      executablePath: executable.executablePath,
      imageRef,
      credentials: { registry, username, token },
      span,
    });
    const reference = `${registry}/${fullRepository}@${digest}`;
    span?.setAttributes({
      'image.digest': digest,
      'image.resolved_ref': reference,
    });
    info(`Image reference ${reference}`);
    return { kind: 'registry', reference };
  }
}
