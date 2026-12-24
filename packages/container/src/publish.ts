import type { Span } from '@vercel/build-utils';
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import type { BuildahClient } from './clients/buildah';
import { VCR_REGISTRY } from './engines/types';
import type {
  ContainerEngine,
  PublishImageParams,
  RegistryCredentials,
} from './engines/types';
import {
  createOciLayoutStagingDir,
  type ImageOutput,
  verifyOciLayout,
} from './oci-layout';
import { ensureRepository, resolveRegistryTarget } from './registry';
import type { RegistryTarget } from './registry';
import type { SchedulesCommand } from './schedules-command';
import {
  DEFAULT_VCR_REGISTRY,
  debug,
  done,
  elapsed,
  existingRegistryAuthFile,
  info,
  isBuildContainer,
  readString,
  shortDigest,
  step,
  toTag,
  withSpan,
} from './util';

export type ContainerImageBuild = (
  | {
      contextDir: string;
      dockerfilePath: string;
      buildArgs?: Record<string, string>;
      buildTarget?: string;
      baseImage?: undefined;
    }
  | {
      baseImage: string;
      contextDir?: undefined;
      dockerfilePath?: undefined;
      buildArgs?: undefined;
      buildTarget?: undefined;
    }
) & {
  repository: string;
  tag: string;
  buildahClient: BuildahClient;
  parentSpan?: Span;
  schedulesCommand?: SchedulesCommand;
};

export interface ImagePublisher {
  readonly mode:
    | 'build_and_push'
    | 'build_and_export'
    | 'build_and_export_and_push';
  readonly spanAttributes: Readonly<Record<string, string>>;
  /**
   * Runs before the engine is touched, so a bad token fails before any
   * toolchain work.
   */
  resolve(span?: Span): Promise<ImagePublication>;
}

export interface ImagePublication {
  /** The reference to build the image under. */
  readonly imageRef: string;
  /** Runs once the toolchain is ready and before the build. */
  connect?(span?: Span): Promise<void>;
  publish(params: PublishImageParams, span?: Span): Promise<ImageOutput>;
}

export function createImagePublisher(params: {
  build: ContainerImageBuild;
  engine: ContainerEngine;
  exportLayout: boolean;
  publishContainerImages?: boolean;
}): ImagePublisher {
  const { build, engine, exportLayout, publishContainerImages } = params;
  return exportLayout && !publishContainerImages
    ? new OciLayoutPublisher(engine, build)
    : new VcrPublisher(engine, build, exportLayout);
}

class VcrPublisher implements ImagePublisher {
  readonly mode: ImagePublisher['mode'];
  readonly spanAttributes = { 'container.registry': VCR_REGISTRY };

  constructor(
    private readonly engine: ContainerEngine,
    private readonly build: ContainerImageBuild,
    private readonly exportLayout: boolean
  ) {
    this.mode = exportLayout ? 'build_and_export_and_push' : 'build_and_push';
  }

  async resolve(span?: Span): Promise<ImagePublication> {
    const { repository, tag } = this.build;
    const target = await resolveRegistryTarget({ repository, tag, span });
    const pushRepository = `${VCR_REGISTRY}/${target.fullRepository}`;
    if (
      this.build.baseImage &&
      imageRepository(this.build.baseImage) === pushRepository
    ) {
      throw new Error(
        `Cannot push derived schedule image to "${pushRepository}" because it is the same repository as the prebuilt base image "${this.build.baseImage}". Rename the schedule or push the base image to a different repository.`
      );
    }

    span?.setAttributes({
      'container.repository': target.fullRepository,
      'image.tag': tag,
      'image.ref': target.imageRef,
      'registry.username': target.username,
    });
    return {
      imageRef: target.imageRef,
      connect: connectSpan => this.connect(target, connectSpan),
      publish: (params, publishSpan) =>
        this.publish(target, params, publishSpan),
    };
  }

  private async connect(target: RegistryTarget, span?: Span): Promise<void> {
    if (this.exportLayout) {
      await this.engine.verifyLayoutExport?.();
    }
    await authenticateRegistry(this.engine, this.credentials(target), span);
    const pullRegistry = baseImageVcrRegistry(this.build.baseImage);
    if (pullRegistry && pullRegistry !== VCR_REGISTRY) {
      await authenticateRegistry(
        this.engine,
        {
          registry: pullRegistry,
          username: target.username,
          token: target.token,
        },
        span
      );
    }
    await withSpan(
      span,
      'container.ensure_repository',
      { 'container.repository': this.build.repository },
      s =>
        ensureRepository(this.build.repository, target.token, target.claims, s)
    );
  }

  private async publish(
    target: RegistryTarget,
    params: PublishImageParams,
    span?: Span
  ): Promise<ImageOutput> {
    if (!this.exportLayout) {
      return this.push(target, params, span);
    }
    const layout = await exportOciLayout(this.engine, params, span);
    try {
      await this.push(target, params, span);
      return layout;
    } catch (error) {
      await rm(layout.directory, { recursive: true, force: true });
      throw error;
    }
  }

  private async push(
    target: RegistryTarget,
    params: PublishImageParams,
    span?: Span
  ): Promise<ImageOutput> {
    const { imageRef } = params;
    const pushStart = Date.now();
    step(`Pushing ${imageRef}`);
    const digest = await withSpan(
      span,
      'container.push',
      { 'image.ref': imageRef },
      () =>
        this.engine.push({
          ...params,
          ...this.credentials(target),
          repository: this.build.repository,
        })
    );
    done(`pushed ${shortDigest(digest)} in ${elapsed(pushStart)}`);

    const reference = `${VCR_REGISTRY}/${target.fullRepository}@${digest}`;
    span?.setAttributes({
      ...(this.exportLayout ? {} : { 'image.digest': digest }),
      'image.resolved_ref': reference,
    });
    info(`Image reference ${reference}`);
    return { kind: 'registry', reference };
  }

  private credentials(target: RegistryTarget): RegistryCredentials {
    return {
      registry: VCR_REGISTRY,
      username: target.username,
      token: target.token,
    };
  }
}

class OciLayoutPublisher implements ImagePublisher {
  readonly mode = 'build_and_export';
  readonly spanAttributes = {};

  constructor(
    private readonly engine: ContainerEngine,
    private readonly build: ContainerImageBuild
  ) {}

  async resolve(span?: Span): Promise<ImagePublication> {
    // Buildah stores unqualified names under `localhost/`. The suffix keeps a
    // concurrent build of the same commit from moving the name before the
    // export.
    const imageRef = `localhost/${this.build.repository}:${this.build.tag}-${randomBytes(4).toString('hex')}`;
    span?.setAttributes({ 'image.tag': this.build.tag, 'image.ref': imageRef });
    // Exporting the result as an OCI layout doesn't stop the build pulling
    // from VCR: a prebuilt VCR base image, or a Dockerfile `FROM` that the
    // push path's login covered.
    const pullRegistry = this.build.dockerfilePath
      ? VCR_REGISTRY
      : baseImageVcrRegistry(this.build.baseImage);
    const pullCredentials = pullRegistry
      ? await resolveVcrPullCredentials(
          this.engine,
          pullRegistry,
          this.build.repository,
          this.build.tag,
          span
        )
      : undefined;
    return {
      imageRef,
      connect: async connectSpan => {
        await this.engine.verifyLayoutExport?.();
        if (pullCredentials) {
          await authenticateRegistry(this.engine, pullCredentials, connectSpan);
        }
      },
      publish: (params, exportSpan) =>
        exportOciLayout(this.engine, params, exportSpan),
    };
  }
}

async function exportOciLayout(
  engine: ContainerEngine,
  params: PublishImageParams,
  span?: Span
): Promise<Extract<ImageOutput, { kind: 'oci-layout' }>> {
  const { imageRef } = params;
  const exportStart = Date.now();
  step('Saving image');
  const directory = await createOciLayoutStagingDir();
  debug(`exporting ${imageRef} as an OCI image layout to ${directory}`);
  try {
    const { manifestDigest } = await withSpan(
      span,
      'container.export_layout',
      { 'image.ref': imageRef },
      async () => {
        await engine.exportLayout(params, directory);
        return verifyOciLayout(directory);
      }
    );
    done(`saved ${shortDigest(manifestDigest)} in ${elapsed(exportStart)}`);

    debug(`OCI layout manifest digest ${manifestDigest}`);
    span?.setAttributes({ 'image.digest': manifestDigest });
    return { kind: 'oci-layout', directory, manifestDigest };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

function baseImageVcrRegistry(
  baseImage: string | undefined
): string | undefined {
  if (!baseImage) return undefined;
  const slash = baseImage.indexOf('/');
  if (slash <= 0) return undefined;
  const host = baseImage.slice(0, slash);
  return host === DEFAULT_VCR_REGISTRY || host === VCR_REGISTRY
    ? host
    : undefined;
}

function imageRepository(imageRef: string): string {
  const at = imageRef.indexOf('@');
  const withoutDigest = at === -1 ? imageRef : imageRef.slice(0, at);
  const slash = withoutDigest.lastIndexOf('/');
  const colon = withoutDigest.indexOf(':', slash + 1);
  return colon === -1 ? withoutDigest : withoutDigest.slice(0, colon);
}

function provisionedRegistryAuthFile(
  engine: ContainerEngine,
  registry: string
): string | undefined {
  // Only buildah reads `~/.config/containers/auth.json` / `REGISTRY_AUTH_FILE`,
  // and the build container provisions it for `DEFAULT_VCR_REGISTRY`.
  if (engine.name !== 'buildah' || registry !== DEFAULT_VCR_REGISTRY) {
    return undefined;
  }
  return existingRegistryAuthFile();
}

async function resolveVcrPullCredentials(
  engine: ContainerEngine,
  registry: string,
  repository: string,
  tag: string,
  span?: Span
): Promise<RegistryCredentials | undefined> {
  const forceLogin = readString(process.env.VERCEL_VCR_FORCE_LOGIN) === '1';
  if (!forceLogin && provisionedRegistryAuthFile(engine, registry)) {
    return undefined;
  }
  // Locally, a developer may have logged Docker in via `vercel vcr login docker`
  // without a project OIDC token in the environment.
  if (!isBuildContainer() && !readString(process.env.VERCEL_OIDC_TOKEN)) {
    return undefined;
  }
  const target = await resolveRegistryTarget({ repository, tag, span });
  return {
    registry,
    username: target.username,
    token: target.token,
  };
}

async function authenticateRegistry(
  engine: ContainerEngine,
  credentials: RegistryCredentials,
  span?: Span
): Promise<void> {
  const forceLogin = readString(process.env.VERCEL_VCR_FORCE_LOGIN) === '1';
  const authFile = forceLogin
    ? undefined
    : provisionedRegistryAuthFile(engine, credentials.registry);
  if (authFile) {
    debug(`registry auth file present: ${authFile}`);
    step(`Using registry credentials from ${authFile}`);
    span?.setAttributes({
      'container.registry': credentials.registry,
      'registry.username': credentials.username,
      'registry.auth_file': authFile,
      'registry.login_skipped': toTag(true),
    });
    done('authenticated via provisioned credentials');
    return;
  }

  step(`Authenticating to ${credentials.registry} as ${credentials.username}`);
  await withSpan(
    span,
    'container.registry_login',
    {
      'container.registry': credentials.registry,
      'registry.username': credentials.username,
    },
    () => engine.login(credentials)
  );
  done('authenticated');
}
