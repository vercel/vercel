import type { ServiceBinding } from './types';

/** Instance counts by region. */
export type DaemonInstances = Record<string, number>;

/** @deprecated Use `DaemonInstances`. */
export type DaemonReplicas = DaemonInstances;

export interface DaemonResources {
  requests: { memory: '1Gi' | '2Gi' | '4Gi' | '8Gi' };
}

/** A Kubernetes-style HTTP liveness probe. */
export interface DaemonLivenessProbe {
  httpGet: {
    path?: string;
    port: number;
    host?: string;
    scheme?: 'HTTP' | 'HTTPS';
    httpHeaders?: Array<{ name: string; value: string }>;
  };
  initialDelaySeconds?: number;
  periodSeconds?: number;
  timeoutSeconds?: number;
  successThreshold?: number;
  failureThreshold?: number;
}

/**
 * A `vercel.json#daemons` entry. Sets either `image`, to run a prebuilt image,
 * or `root` and `entrypoint`, to build one.
 */
export interface DaemonConfig {
  root?: string;
  entrypoint?: string;
  /** Prebuilt Vercel Container Registry image to run instead of building one. */
  image?: string;
  command?: string[];
  instances?: DaemonInstances;
  /** @deprecated Use `instances`. Ignored when `instances` is set. */
  replicas?: DaemonInstances;
  resources?: DaemonResources;
  terminationGracePeriodSeconds?: number;
  livenessProbe?: DaemonLivenessProbe;
  /** Bindings to services in the same deployment. */
  bindings?: Array<Required<ServiceBinding>>;
  /** ID of the perimeter (`pmtr_...`) the daemon runs inside. */
  perimeter?: string;
}

/**
 * Valid daemon names: service names, minus separator runs that aren't valid
 * in an image repository name (`a___b`, `a_-b`), because each daemon's image
 * gets its own repository named after it.
 */
export const DAEMON_NAME_PATTERN = '^[a-z][a-z0-9]*(?:(?:_|__|-+)[a-z0-9]+)*$';

/**
 * Images that `vercel.json` can reference with `image`: Vercel Container
 * Registry images with an optional tag, digest, or both. A ref with neither
 * means `:latest`; see `normalizeVcrImageRef`.
 */
export const VCR_IMAGE_PATTERN =
  '^vcr\\.vercel\\.com(?:/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*){3}' +
  '(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$';

const VCR_IMAGE_EXAMPLE = 'vcr.vercel.com/<team>/<project>/<repository>:<tag>';

/**
 * Why `image` can't be referenced from `vercel.json`, as a clause such as
 * "must come from Vercel Container Registry ...", or `undefined` when it can.
 * Only the format is checked: whether the image exists, and whether this
 * project may pull it, is checked when the deployment is created.
 */
export function getVcrImageProblem(image: unknown): string | undefined {
  if (typeof image !== 'string' || !image.startsWith('vcr.vercel.com/')) {
    return `must come from Vercel Container Registry, such as "${VCR_IMAGE_EXAMPLE}". Other registries aren't supported.`;
  }
  if (image.length <= 1024 && new RegExp(VCR_IMAGE_PATTERN).test(image)) {
    return undefined;
  }
  return 'must be in the form "vcr.vercel.com/<team>/<project>/<repository>", optionally followed by ":<tag>" or "@sha256:<digest>".';
}

/**
 * The ref to put in Build Output for a valid `vercel.json` `image`: a ref with
 * neither a tag nor a digest gets an explicit `:latest`, so the deployment
 * resolves an unambiguous tag. A tag, a digest, or both are kept as written;
 * the deployment resolves a tag to a digest.
 */
export function normalizeVcrImageRef(image: string): string {
  if (image.includes('@')) return image;
  const tagAt = image.indexOf(':', image.lastIndexOf('/') + 1);
  return tagAt === -1 ? `${image}:latest` : image;
}

/**
 * Service settings that only apply when Vercel builds the service, so a
 * service that runs a prebuilt `image` can't set them.
 */
export const SERVICE_IMAGE_BUILD_SETTINGS = [
  'entrypoint',
  'framework',
  'installCommand',
  'buildCommand',
  'devCommand',
  'outputDirectory',
  'publishContainerImages',
] as const;

/** Map of daemon name to daemon configuration for `vercel.json#daemons`. */
export type Daemons = Record<string, DaemonConfig>;

/** Build Output API descriptor written to `daemons/<name>/.vc-config.json`. */
export interface DaemonOutput {
  runtime: 'container';
  image: string;
  command?: string[];
  instances: DaemonInstances;
  resources?: DaemonResources;
  terminationGracePeriodSeconds?: number;
  livenessProbe?: DaemonLivenessProbe;
  bindings?: Array<Required<ServiceBinding>>;
  perimeter?: string;
}

/**
 * Names of the daemons in `vercel.json#daemons`. Safe on unvalidated config,
 * where `daemons` may not be an object.
 */
export function getDaemonNames(
  config: { daemons?: unknown } | null | undefined
): string[] {
  const daemons = config?.daemons;
  if (
    typeof daemons !== 'object' ||
    daemons === null ||
    Array.isArray(daemons)
  ) {
    return [];
  }
  return Object.keys(daemons);
}

/**
 * The VCR repository a daemon's image is pushed to, under the project's
 * namespace. Service names can't contain `.`, so it never matches a service's
 * repository, which is named after the service. Repeated dashes collapse like
 * they do for services, so `a-b` and `a--b` share one.
 */
export function getDaemonImageRepository(name: string): string {
  return `daemon.${name.replace(/-+/g, '-')}`;
}
