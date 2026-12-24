import type { Span } from '@vercel/build-utils';
import { resolveVcrRegistry } from '../util';

export const VCR_REGISTRY = resolveVcrRegistry();

/** Images must target linux/amd64 — the only architecture currently supported. */
export const TARGET_PLATFORM = 'linux/amd64';

export const DIGEST_RE = /^sha256:[a-f0-9]{64}$/;

/** Build `--build-arg KEY=VALUE` flags from the params' project build env. */
export function buildArgFlags(params: { buildArgs?: Record<string, string> }) {
  const flags: string[] = [];
  for (const [key, value] of Object.entries(params.buildArgs ?? {})) {
    flags.push('--build-arg', `${key}=${value}`);
  }
  return flags;
}

/** Build `--target STAGE` flags from the params' Dockerfile stage. */
export function buildTargetFlags(params: { buildTarget?: string }) {
  return params.buildTarget ? ['--target', params.buildTarget] : [];
}

/**
 * The subset of {@link BuildPushParams} needed to authenticate to a registry,
 * for callers with no Dockerfile or build context (the buildpack path).
 */
export interface RegistryCredentials {
  registry: string;
  username: string;
  token: string;
}

export interface BuildParams {
  contextDir: string;
  dockerfilePath: string;
  imageRef: string;
  /**
   * Project build env (from `meta.buildEnv`) forwarded to the image build as
   * `--build-arg KEY=VALUE`, so Dockerfiles can consume declared `ARG`s during
   * build — matching how other builders run build steps with the build env.
   * Only the project's build env is included, never the build container's own
   * internal environment.
   */
  buildArgs?: Record<string, string>;
  /** Dockerfile stage to build (`--target`); defaults to the last stage. */
  buildTarget?: string;
  /** Restored store images need fresh base images and one shared local tag. */
  useBuildahStoreCache?: boolean;
  /** The Dockerfile's base image was just built and isn't in a registry yet. */
  baseImageIsLocal?: boolean;
  span?: Span;
}

/** Target image identity and cache settings shared by build, push, and layout export. */
export type PublishImageParams = Pick<
  BuildParams,
  'imageRef' | 'useBuildahStoreCache' | 'span'
>;

export interface PushImageParams
  extends PublishImageParams,
    RegistryCredentials {
  /** Bare repository name (without team/project prefix), for error messages. */
  repository: string;
}

export interface BuildPushParams extends BuildParams, RegistryCredentials {
  /** Bare repository name (without team/project prefix), for error messages. */
  repository: string;
}

/**
 * Pluggable container image toolchain. Docker is used on developer machines;
 * buildah is used in the Vercel build container (daemonless, smaller footprint).
 */
export interface ContainerEngine {
  readonly name: string;

  /** Verify the toolchain is installed and usable before build/login/push. */
  ensureReady(span?: Span): Promise<void>;

  /** Best-effort diagnostics; must not fail the build. */
  logDiagnostics(span?: Span): Promise<void>;

  /**
   * Prepare the runtime environment (e.g. start dockerd). No-op for daemonless
   * engines. The callback runs build/login/push inside this scope.
   */
  withRuntime<T>(span: Span | undefined, fn: () => Promise<T>): Promise<T>;

  /**
   * Pull a remote base image and return the immutable reference to inspect and
   * derive from (or `imageRef` if none can be resolved).
   */
  pull?(imageRef: string): Promise<string>;
  /** Build the image and return the local reference it was tagged with. */
  build(params: BuildParams): Promise<string>;
  /** ONBUILD triggers declared on an image. */
  onBuildTriggers?(imageRef: string): Promise<string[]>;
  login(params: RegistryCredentials): Promise<void>;
  /** Push the image and return the digest of the manifest the registry stored. */
  push(params: PushImageParams): Promise<string>;
  /** Fail before building if the engine can't export an OCI layout. */
  verifyLayoutExport?(): Promise<void>;
  exportLayout(params: PublishImageParams, directory: string): Promise<void>;

  /**
   * Verify the engine's storage is configured as intended (e.g. native overlay
   * on the mounted cell volume) before building. MAY throw to fail the build
   * fast when storage is misconfigured. Runs before build/login/push.
   */
  verifyStorage?(span?: Span): Promise<void>;

  /**
   * Best-effort report of the engine's effective on-disk image store (graph
   * root, run root, driver, backing filesystem). Used to confirm the build is
   * using the mounted cell storage volume. Must not fail the build.
   */
  reportStorage?(span?: Span): Promise<void>;
}
