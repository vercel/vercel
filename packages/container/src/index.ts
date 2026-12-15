import type {
  BuildOptions,
  BuildResultV2,
  ContainerImageConfig,
  Files,
  Span,
} from '@vercel/build-utils';
import {
  ContainerImage,
  getDaemonImageRepository,
  getLambdaOptionsFromFunction,
  getReportedServiceType,
  glob,
} from '@vercel/build-utils';
import {
  buildPrebuiltSchedulesCommandImage,
  buildSchedulesCommandImage,
  SCHEDULES_COMMAND_ENV,
  type SchedulesCommand,
} from './schedules-command';
import { generateProjectManifest } from './diagnostics';
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { selectContainerEngine, TARGET_PLATFORM } from './engines';
import type {
  BuildParams,
  ContainerEngine,
  PublishImageParams,
} from './engines/types';
import { BuildahClient } from './clients/buildah';
import { buildBuildpackImage } from './buildpacks/build';
import { BUILDPACK_FAILED_EXIT_CODE } from './buildpacks/lifecycle/lifecycle';
import type { ImageSource } from './image-source';
import { resolveImageSource } from './image-source';
import { resolveBuildContext } from './build-context';
import { BuildahStoreCache } from './buildah-store-cache/cache';
import { buildahStoreCacheEnabled } from './buildah-store-cache/config';
import { sharedBuildahStoreLock } from './buildah-store-cache/lock';
import {
  type ImageOutput,
  ociLayoutRequested,
  publishContainerImagesByDefault,
} from './oci-layout';
import { createImagePublisher, type ContainerImageBuild } from './publish';
import {
  debug,
  devImageTag,
  done,
  elapsed,
  findDockerfile,
  info,
  normalizeCommand,
  readString,
  resolveBuildTarget,
  type RunError,
  step,
  toTag,
  withSpan,
} from './util';

export const version = 2;

/**
 * Output path for the container function.
 *
 * Deliberately not `index`: the filesystem handler resolves `/` to an `index`
 * output, so a rewrite landing on `/` would dispatch there before the catch-all
 * can copy the resolved destination into the runtime request path.
 */
export const CONTAINER_OUTPUT_PATH = 'container';

export { startDevServer } from './dev';
export { prepareCache } from './prepare-cache';
export { diagnostics } from './diagnostics';
export {
  ExecutableImageBuilder,
  type BuildExecutableImageOptions,
  type ExecutableImage,
  type ExecutableImageBuilderOptions,
} from './executable-image';

function resolveFunctionSourceFile(options: BuildOptions): string {
  const entrypoint = readString(options.entrypoint) ?? '';
  if (entrypoint === '<detect>') {
    return findDockerfile(options.workPath) ?? entrypoint;
  }
  return entrypoint;
}

// Single-component OCI / VCR repository grammar without `.`, so hashed
// fallback names (`schedule.<readable>.<hash>`) cannot collide with valid ones.
const PREBUILT_SCHEDULE_REPO_RE = /^[a-z0-9]+(?:(?:_|__|-+)[a-z0-9]+)*$/;

/**
 * Derive a valid, distinct repository name for a prebuilt command schedule
 * under `schedule.` without changing legacy Dockerfile schedule naming.
 */
function prebuiltScheduleRepository(name: string): string {
  if (PREBUILT_SCHEDULE_REPO_RE.test(name)) {
    return `schedule.${name}`;
  }
  const readable = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 128)
    .replace(/-+$/g, '');
  const suffix = createHash('sha256').update(name).digest('hex').slice(0, 8);
  return readable ? `schedule.${readable}.${suffix}` : `schedule.${suffix}`;
}

function sanitizeRepository(name: string): string {
  const sanitized = name
    .toLowerCase()
    .replace(/[^a-z0-9-_./]/g, '-')
    .replace(/-+/g, '-')
    .replace(/(^[-/.]+)|([-/.]+$)/g, '');
  return sanitized || 'service';
}

function resolveImageTag(): string {
  const sha = readString(process.env.VERCEL_GIT_COMMIT_SHA);
  if (sha) {
    return sha.slice(0, 12);
  }
  const deploymentId = readString(process.env.VERCEL_DEPLOYMENT_ID);
  if (deploymentId) {
    return deploymentId.replace(/[^a-z0-9-_.]/gi, '-');
  }
  return `build-${Date.now().toString(36)}`;
}

async function prepareToolchain(
  engine: ContainerEngine,
  span?: Span
): Promise<void> {
  await withSpan(
    span,
    'container.ensure_toolchain_ready',
    { 'container.engine': engine.name },
    s => engine.ensureReady(s)
  );

  await withSpan(
    span,
    'container.toolchain_diagnostics',
    { 'container.engine': engine.name },
    s => engine.logDiagnostics(s)
  );

  // Verify storage is configured as intended (native overlay on the
  // mounted cell volume) before doing any work. Fails the build fast if
  // misconfigured rather than silently running on slow vfs.
  await withSpan(
    span,
    'container.verify_storage',
    { 'container.engine': engine.name },
    s => engine.verifyStorage?.(s) ?? Promise.resolve()
  );
}

async function buildImage(
  engine: ContainerEngine,
  build: ContainerImageBuild,
  publishParams: PublishImageParams,
  span?: Span
): Promise<void> {
  const { imageRef } = publishParams;
  const buildStart = Date.now();

  if (build.baseImage !== undefined) {
    debug(`base image: ${build.baseImage}`);
    debug(`platform:   ${TARGET_PLATFORM}`);
    step(`${engine.name} build (${TARGET_PLATFORM}, from ${build.baseImage})`);
    await withSpan(
      span,
      'container.image_build',
      {
        'image.ref': imageRef,
        'image.platform': TARGET_PLATFORM,
        'image.base': build.baseImage,
      },
      async () => {
        await buildPrebuiltSchedulesCommandImage(
          engine,
          publishParams,
          build.baseImage
        );
      }
    );
    done(`built in ${elapsed(buildStart)}`);
    return;
  }

  const buildParams: BuildParams = {
    ...publishParams,
    contextDir: build.contextDir,
    dockerfilePath: build.dockerfilePath,
    buildArgs: build.buildArgs,
    buildTarget: build.buildTarget,
  };
  const { dockerfilePath, contextDir, buildArgs, buildTarget } = buildParams;
  debug(`dockerfile: ${dockerfilePath}`);
  debug(`context:    ${contextDir}`);
  debug(`platform:   ${TARGET_PLATFORM}`);
  debug(`target:     ${buildTarget ?? '(last stage)'}`);
  debug(
    `build args:  ${
      buildArgs ? Object.keys(buildArgs).length : 0
    } (from project build env)`
  );

  step(
    `${engine.name} build (${TARGET_PLATFORM}${
      buildTarget ? `, target ${buildTarget}` : ''
    })`
  );
  await withSpan(
    span,
    'container.image_build',
    {
      'image.ref': imageRef,
      'image.platform': TARGET_PLATFORM,
      'image.build_target': buildTarget,
    },
    async () => {
      if (build.schedulesCommand) {
        await buildSchedulesCommandImage(engine, buildParams);
      } else {
        await engine.build(buildParams);
      }
    }
  );
  done(`built in ${elapsed(buildStart)}`);
}

/** Post-build confirmation of the effective image store (debug-only). */
function reportStorage(engine: ContainerEngine, span?: Span): Promise<void> {
  return withSpan(
    span,
    'container.report_storage',
    { 'container.engine': engine.name },
    s => engine.reportStorage?.(s) ?? Promise.resolve()
  );
}

async function buildAndPublishImage(
  build: ContainerImageBuild,
  options: { exportLayout: boolean; publishContainerImages?: boolean }
): Promise<ImageOutput> {
  const engine = selectContainerEngine(build.buildahClient);
  const publisher = createImagePublisher({ build, engine, ...options });
  build.parentSpan?.setAttributes({ 'container.mode': publisher.mode });

  return withSpan(
    build.parentSpan,
    `container.${publisher.mode}`,
    {
      'container.engine': engine.name,
      'container.repository': build.repository,
      ...publisher.spanAttributes,
    },
    async buildSpan => {
      const publication = await publisher.resolve(buildSpan);
      const { imageRef } = publication;
      const publishParams: PublishImageParams = {
        imageRef,
        useBuildahStoreCache: buildahStoreCacheEnabled(),
        span: buildSpan,
      };
      return engine.withRuntime(buildSpan, async () => {
        await prepareToolchain(engine, buildSpan);
        await publication.connect?.(buildSpan);

        // Layout-only builds use a local image name that isn't useful to users.
        const imageName =
          publisher.mode === 'build_and_export' ? build.repository : imageRef;
        info(`Building image ${imageName} (${engine.name})`);
        const buildStart = Date.now();
        await buildImage(engine, build, publishParams, buildSpan);

        const image = await publication.publish(publishParams, buildSpan);
        await reportStorage(engine, buildSpan);

        debug(
          `container ${publisher.mode} total: ${elapsed(buildStart)} ` +
            `(build + publish + storage report)`
        );
        return image;
      });
    }
  );
}

async function containerImageFields(
  image: ImageOutput
): Promise<Pick<ContainerImageConfig, 'handler' | 'image'> & { files: Files }> {
  if (image.kind === 'registry') {
    // For `runtime: 'container'` the OCI image reference is carried in
    // `handler`; the platform surfaces it as the container image downstream
    // (vercel/api#76729).
    return { files: {}, handler: image.reference };
  }
  // The deployment uses the layout's manifest digest, even if we also pushed to VCR.
  return {
    files: await glob('**', image.directory),
    handler: image.manifestDigest,
    image: { type: 'oci-layout', path: 'image' },
  };
}

// Daemons do not read layouts from the Build Output yet, so they keep pushing.
function shouldExportOciLayout(config: BuildOptions['config']): boolean {
  return ociLayoutRequested() && !config.daemon;
}

function shouldPublishContainerImages(config: BuildOptions['config']): boolean {
  return typeof config.publishContainerImages === 'boolean'
    ? config.publishContainerImages
    : publishContainerImagesByDefault();
}

async function resolveImageOutput(
  options: BuildOptions,
  source: ImageSource,
  buildahClient: BuildahClient,
  span?: Span,
  schedulesCommand?: SchedulesCommand
): Promise<ImageOutput> {
  const { config, meta } = options;
  const { daemon } = config;
  const exportLayout = shouldExportOciLayout(config);

  span?.setAttributes({
    'container.has_dockerfile': toTag(source.kind === 'dockerfile'),
    'container.is_dev': toTag(Boolean(meta?.isDev)),
  });

  if (source.kind === 'prebuilt') {
    if (!schedulesCommand) {
      span?.setAttributes({ 'container.mode': 'prebuilt' });
      info(`Using prebuilt image ${source.imageRef}`);
      return { kind: 'registry', reference: source.imageRef };
    }
    if (meta?.isDev) {
      const tag = devImageTag(options.service?.name ?? 'schedule');
      span?.setAttributes({ 'container.mode': 'dev', 'image.tag': tag });
      return { kind: 'registry', reference: tag };
    }
    // Namespace derived prebuilt-schedule repos under `schedule.` (matching
    // `daemon.<name>`) so a schedule named `nightly` doesn't collide with a
    // user-managed `nightly` repository.
    const repository = prebuiltScheduleRepository(
      options.service?.name ?? 'schedule'
    );
    const tag = resolveImageTag();
    span?.setAttributes({
      'container.repository': repository,
      'container.base_image': source.imageRef,
      'image.tag': tag,
    });
    return buildAndPublishImage(
      {
        baseImage: source.imageRef,
        repository,
        tag,
        buildahClient,
        parentSpan: span,
        schedulesCommand,
      },
      { exportLayout }
    );
  }

  if (source.kind === 'buildpack') {
    const { buildpack } = source;
    if (meta?.isDev) {
      const tag = devImageTag(options.service?.name ?? 'service');
      span?.setAttributes({
        'container.mode': 'buildpack-dev',
        'buildpack.runtime': buildpack.runtime,
        'image.tag': tag,
      });
      return { kind: 'registry', reference: tag };
    }

    const repository = daemon
      ? getDaemonImageRepository(daemon.name)
      : sanitizeRepository(options.service?.name ?? buildpack.runtime);
    const tag = resolveImageTag();
    span?.setAttributes({
      'buildpack.runtime': buildpack.runtime,
      'container.repository': repository,
      'image.tag': tag,
    });
    // CLI builds inherit CGO through process.env; keep other host variables out.
    const buildEnv = buildArgsFromEnv(
      meta?.buildEnv ??
        (buildpack.runtime === 'go'
          ? { CGO_ENABLED: process.env.CGO_ENABLED }
          : undefined)
    );
    try {
      return await buildBuildpackImage({
        buildpack,
        files: options.files,
        workPath: options.workPath,
        repoRootPath: options.repoRootPath,
        service: options.service,
        repository,
        tag,
        config,
        meta,
        buildEnv,
        buildahClient,
        parentSpan: span,
        exportLayout,
      });
    } catch (error) {
      if (
        daemon &&
        (error as RunError).exitCode === BUILDPACK_FAILED_EXIT_CODE
      ) {
        throw new Error(
          `Failed to build daemon "${daemon.name}" (root "${daemon.root}") with the ${buildpack.runtime} buildpack. Its error is above.`
        );
      }
      throw error;
    }
  }

  const { dockerfileRel, dockerfilePath } = source;

  if (meta?.isDev) {
    // In dev the image is built and run locally from the Dockerfile by
    // `startDevServer` (see ./dev.ts `resolveDevImage`), which never pushes to
    // a registry. The `build()` path must not push either, so we don't build
    // here — we only return a stable local tag for the build output. The
    // resolved entrypoint is always a Dockerfile/Containerfile (containers have
    // no prebuilt-image input), so there is nothing to error on.
    const serviceName = options.service?.name;
    const tag = devImageTag(
      serviceName ?? path.basename(dockerfileRel).split('.')[0]
    );
    span?.setAttributes({ 'container.mode': 'dev', 'image.tag': tag });
    return { kind: 'registry', reference: tag };
  }

  // Named services derive the registry repository from the service name. A
  // root (non-service) container deploy has no service name, so fall back to
  // the Dockerfile's base name (e.g. `Dockerfile.vercel` -> `dockerfile`,
  // `Containerfile.vercel` -> `containerfile`). The repository is already
  // namespaced by owner/project from the OIDC claims, so this leaf only needs
  // to be stable per project. Daemons get their own repositories, so a daemon
  // and a service may share a name.
  const repository = daemon
    ? getDaemonImageRepository(daemon.name)
    : sanitizeRepository(
        options.service?.name ?? path.basename(dockerfileRel).split('.')[0]
      );
  const tag = resolveImageTag();
  const contextDir = await resolveBuildContext({
    repoRootPath: options.repoRootPath,
    workPath: options.workPath,
    contextDir:
      daemon || schedulesCommand || options.service
        ? options.workPath
        : path.dirname(dockerfilePath),
    dockerfilePath,
  });
  // Daemons, command schedules, and services use their root as context,
  // including nested Dockerfiles. A root (non-service) container deploy builds
  // from the Dockerfile's directory.
  const contextIsRoot =
    Boolean(daemon || schedulesCommand || options.service) ||
    path.dirname(path.normalize(dockerfileRel)) === '.';

  // Forward the project's build env to the image build as `--build-arg`s, so
  // Dockerfiles can consume declared `ARG`s during build — matching how other
  // builders run build steps with the build env. Only the project's build env
  // (`meta.buildEnv`) is used, never the build container's own environment.
  const buildArgs = buildArgsFromEnv(meta?.buildEnv);

  span?.setAttributes({
    'container.repository': repository,
    'container.context_is_root': toTag(contextIsRoot),
    'image.tag': tag,
  });
  return buildAndPublishImage(
    {
      contextDir,
      dockerfilePath,
      repository,
      tag,
      buildArgs,
      buildTarget: resolveBuildTarget(options.config),
      buildahClient,
      parentSpan: span,
      schedulesCommand,
    },
    {
      exportLayout,
      publishContainerImages: shouldPublishContainerImages(config),
    }
  );
}

/** Coerce a build env map to string-only `--build-arg` values. */
function buildArgsFromEnv(
  env: Record<string, string | undefined> | undefined
): Record<string, string> | undefined {
  if (!env) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export async function build(options: BuildOptions): Promise<BuildResultV2> {
  const source = resolveImageSource(options, 'build');
  const schedulesCommand = options.config.schedulesCommand as
    | SchedulesCommand
    | undefined;
  const buildahClient = new BuildahClient(sharedBuildahStoreLock);
  // Opening an empty store would make later services skip the restore.
  if (
    !options.meta?.isDev &&
    selectContainerEngine(buildahClient).name === 'buildah'
  ) {
    await BuildahStoreCache.forProject(options, buildahClient).beforeBuild({
      buildsWithBuildah:
        source.kind !== 'prebuilt' || schedulesCommand !== undefined,
      span: options.span,
    });
  }
  const image = await withSpan(
    options.span,
    'container.resolve_image',
    { 'service.name': options.service?.name },
    span =>
      resolveImageOutput(options, source, buildahClient, span, schedulesCommand)
  );

  try {
    return await createBuildResult(options, source, schedulesCommand, image);
  } catch (error) {
    // The CLI moves a layout out of its staging directory, which it never does
    // for a build that fails.
    if (image.kind === 'oci-layout') {
      await rm(image.directory, { recursive: true, force: true });
    }
    throw error;
  }
}

async function createBuildResult(
  options: BuildOptions,
  source: ImageSource,
  schedulesCommand: SchedulesCommand | undefined,
  image: ImageOutput
): Promise<BuildResultV2> {
  const { daemon } = options.config;

  if (daemon) {
    if (image.kind !== 'registry') {
      throw new Error(
        `Daemon "${daemon.name}" was built as an OCI image layout, but daemons run from the registry.`
      );
    }
    await generateProjectManifest({
      workPath: options.workPath,
      framework: options.diagnosticsValues?.framework,
      daemonName: daemon.name,
    });
    return {
      output: {},
      daemons: {
        [daemon.name]: {
          runtime: 'container',
          image: image.reference,
          // Checked by vercel.json validation: a daemon sets one of them.
          instances: (daemon.instances ?? daemon.replicas)!,
          // A command replaces the image's entrypoint, which for a buildpack
          // image is the launcher; the buildpack bakes the command in instead.
          ...(daemon.command &&
            source.kind !== 'buildpack' && { command: daemon.command }),
          ...(daemon.resources && { resources: daemon.resources }),
          ...(daemon.terminationGracePeriodSeconds !== undefined && {
            terminationGracePeriodSeconds: daemon.terminationGracePeriodSeconds,
          }),
          ...(daemon.livenessProbe && { livenessProbe: daemon.livenessProbe }),
          ...(daemon.bindings?.length && {
            bindings: daemon.bindings.map(({ type, service, format, env }) => ({
              type,
              service,
              format,
              env,
            })),
          }),
          ...(daemon.perimeter && { perimeter: daemon.perimeter }),
        },
      },
    };
  }

  const lambdaOptions = await getLambdaOptionsFromFunction({
    sourceFile: resolveFunctionSourceFile(options),
    config: options.config,
    isScheduleEntrypoint: schedulesCommand !== undefined,
  });

  const command =
    source.kind === 'buildpack' || schedulesCommand
      ? undefined
      : normalizeCommand(options.config.command);

  await generateProjectManifest({
    workPath: options.workPath,
    framework: options.diagnosticsValues?.framework,
    serviceType: options.service
      ? getReportedServiceType(options.service)
      : undefined,
  });

  // Do a normal build: a catch-all route forwards every request to the
  // function. Without it there is no `/` route, so for a service the top-level
  // service rewrite resolves to nothing (vercel/vercel#16648), and for a root
  // (non-service) container deploy nothing reaches the function at all. The
  // only service-specific concern, nesting the output under
  // `services/<name>/`, is handled by the CLI, not here.
  const routes = [
    { handle: 'filesystem' as const },
    // This route matches the resolved destination after rewrites. Copy that
    // path into the runtime request before dispatching the container so its
    // application routing observes the rewrite.
    {
      src: '/(.*)',
      dest: `/${CONTAINER_OUTPUT_PATH}`,
      transforms: [
        {
          type: 'request.path' as const,
          op: 'set' as const,
          args: '/$1',
        },
      ],
    },
  ];

  // The scheduler requests a function by its path, which the runtime logs
  // show, so a command schedule's function takes its service's name. The CLI
  // builds every command schedule as a service named after the schedule.
  const outputPath = schedulesCommand
    ? options.service!.name!
    : CONTAINER_OUTPUT_PATH;

  return {
    routes: schedulesCommand ? [] : routes,
    output: {
      [outputPath]: new ContainerImage({
        ...(await containerImageFields(image)),
        runtime: 'container',
        environment: schedulesCommand
          ? {
              [SCHEDULES_COMMAND_ENV]: JSON.stringify(schedulesCommand.command),
            }
          : {},
        ...(command ? { command } : {}),
        ...lambdaOptions,
      }),
    },
  };
}
