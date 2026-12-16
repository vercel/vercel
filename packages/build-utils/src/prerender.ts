import type { File, HasField, Chain } from './types';
import { Lambda } from './lambda';

/**
 * The framework's own description of what it prerendered at build time,
 * rather than re-deriving it from build artifacts. These are *initial*
 * values: revalidation can regenerate a route's output over the lifetime of
 * a deployment, so readers must treat them as the state as of the build,
 * not as live state.
 */
export interface PrerenderInitialMetadata {
  /**
   * What has to happen at request time to finish the response, as of build
   * time: `static` needs no server compute, `resuming` streams the static
   * response while the server resumes postponed work, and `blocking` cannot
   * start the response until request-time compute starts.
   */
  compute: 'blocking' | 'resuming' | 'static';
  /**
   * Byte size of the prerendered HTML shell, when the entry has one. `0` is
   * a real size — a shell that postponed everything — and `undefined` means
   * there is no HTML shell to measure (route handlers, Pages Router).
   */
  htmlSize?: number;
}

export type PrerenderOnMiss = 'sync' | 'dynamic';

export type PrerenderExperimentalBypassFor = Array<
  | HasField[number]
  | {
      type: 'method';
      value: NonNullable<HasField[number]['value']>;
    }
>;

interface PrerenderOptions {
  expiration: number | false;
  staleExpiration?: number;
  lambda?: Lambda;
  fallback: File | null;
  group?: number;
  bypassToken?: string | null /* optional to be non-breaking change */;
  allowQuery?: string[];
  allowHeader?: string[];
  initialHeaders?: Record<string, string>;
  initialStatus?: number;
  passQuery?: boolean;
  sourcePath?: string;
  experimentalBypassFor?: PrerenderExperimentalBypassFor;
  experimentalStreamingLambdaPath?: string;
  chain?: Chain;
  exposeErrBody?: boolean;
  partialFallback?: boolean;
  initialMetadata?: PrerenderInitialMetadata;
  onMiss?: PrerenderOnMiss;
}

export class Prerender {
  public type: 'Prerender';
  /**
   * `expiration` is `revalidate` in Next.js terms, and `s-maxage` in
   * `cache-control` terms.
   */
  public expiration: number | false;
  /**
   * `staleExpiration` is `expire` in Next.js terms, and
   * `stale-while-revalidate` + `s-maxage` in `cache-control` terms. It's
   * expected to be undefined if `expiration` is `false`.
   */
  public staleExpiration?: number;
  public lambda?: Lambda;
  public fallback: File | null;
  public group?: number;
  public bypassToken: string | null;
  public allowQuery?: string[];
  public allowHeader?: string[];
  public initialHeaders?: Record<string, string>;
  public initialStatus?: number;
  public passQuery?: boolean;
  public sourcePath?: string;
  public experimentalBypassFor?: PrerenderExperimentalBypassFor;
  public experimentalStreamingLambdaPath?: string;
  public chain?: Chain;
  public exposeErrBody?: boolean;
  public partialFallback?: boolean;
  /**
   * The framework's build-time serving metadata for this prerender.
   * `undefined` when the framework did not provide it, which is legitimate:
   * not-found routes, Pages Router `fallback: false` templates, and builds
   * from frameworks that predate the field carry none.
   */
  public initialMetadata?: PrerenderInitialMetadata;
  /** Serving mode when no prerendered output exists yet. Absent means `sync`. Interpreted by the proxy; carried unvalidated. */
  public onMiss?: PrerenderOnMiss;

  constructor({
    expiration,
    staleExpiration,
    lambda,
    fallback,
    group,
    bypassToken,
    allowQuery,
    allowHeader,
    initialHeaders,
    initialStatus,
    passQuery,
    sourcePath,
    experimentalBypassFor,
    experimentalStreamingLambdaPath,
    chain,
    exposeErrBody,
    partialFallback,
    initialMetadata,
    onMiss,
  }: PrerenderOptions) {
    this.type = 'Prerender';
    this.expiration = expiration;
    this.staleExpiration = staleExpiration;
    this.sourcePath = sourcePath;
    this.initialMetadata = initialMetadata;
    this.onMiss = onMiss;

    this.lambda = lambda;
    if (this.lambda) {
      // "ISR" is the platform default lambda label for prerender functions
      this.lambda.operationType = this.lambda.operationType || 'ISR';
    }

    if (
      typeof group !== 'undefined' &&
      (group <= 0 || !Number.isInteger(group))
    ) {
      throw new Error(
        'The `group` argument for `Prerender` needs to be a natural number.'
      );
    }
    this.group = group;

    if (passQuery === true) {
      this.passQuery = true;
    } else if (
      typeof passQuery !== 'boolean' &&
      typeof passQuery !== 'undefined'
    ) {
      throw new Error(
        `The \`passQuery\` argument for \`Prerender\` must be a boolean.`
      );
    }

    if (bypassToken == null) {
      this.bypassToken = null;
    } else if (typeof bypassToken === 'string') {
      if (bypassToken.length < 32) {
        // Enforce 128 bits of entropy for safety reasons (UUIDv4 size)
        throw new Error(
          'The `bypassToken` argument for `Prerender` must be 32 characters or more.'
        );
      }
      this.bypassToken = bypassToken;
    } else {
      throw new Error(
        'The `bypassToken` argument for `Prerender` must be a `string`.'
      );
    }

    if (experimentalBypassFor !== undefined) {
      if (
        !Array.isArray(experimentalBypassFor) ||
        experimentalBypassFor.some(
          field =>
            typeof field !== 'object' ||
            typeof field.type !== 'string' ||
            ((field.type === 'host' || field.type === 'method') &&
              'key' in field) ||
            (field.type !== 'host' &&
              field.type !== 'method' &&
              typeof field.key !== 'string') ||
            (field.value !== undefined &&
              typeof field.value !== 'string' &&
              (typeof field.value !== 'object' ||
                field.value === null ||
                Array.isArray(field.value)))
        )
      ) {
        throw new Error(
          'The `experimentalBypassFor` argument for `Prerender` must be Array of objects with fields `type`, `key` and optionally `value`.'
        );
      }

      if (
        experimentalBypassFor.some(
          field => field.type === 'method' && field.value === undefined
        )
      ) {
        throw new Error(
          'The `value` field is required for `experimentalBypassFor` rules with type `method`.'
        );
      }

      this.experimentalBypassFor = experimentalBypassFor;
    }

    if (typeof fallback === 'undefined') {
      throw new Error(
        'The `fallback` argument for `Prerender` needs to be a `FileBlob`, `FileFsRef`, `FileRef`, or null.'
      );
    }
    this.fallback = fallback;

    if (initialHeaders !== undefined) {
      if (
        !initialHeaders ||
        typeof initialHeaders !== 'object' ||
        Object.entries(initialHeaders).some(
          ([key, value]) => typeof key !== 'string' || typeof value !== 'string'
        )
      ) {
        throw new Error(
          `The \`initialHeaders\` argument for \`Prerender\` must be an object with string key/values`
        );
      }
      this.initialHeaders = initialHeaders;
    }

    if (initialStatus !== undefined) {
      if (initialStatus <= 0 || !Number.isInteger(initialStatus)) {
        throw new Error(
          `The \`initialStatus\` argument for \`Prerender\` must be a natural number.`
        );
      }
      this.initialStatus = initialStatus;
    }

    if (allowQuery !== undefined) {
      if (!Array.isArray(allowQuery)) {
        throw new Error(
          'The `allowQuery` argument for `Prerender` must be Array.'
        );
      }
      if (!allowQuery.every(q => typeof q === 'string')) {
        throw new Error(
          'The `allowQuery` argument for `Prerender` must be Array of strings.'
        );
      }
      this.allowQuery = allowQuery;
    }

    if (allowHeader !== undefined) {
      if (!Array.isArray(allowHeader)) {
        throw new Error(
          'The `allowHeader` argument for `Prerender` must be Array.'
        );
      }
      if (!allowHeader.every(q => typeof q === 'string')) {
        throw new Error(
          'The `allowHeader` argument for `Prerender` must be Array of strings.'
        );
      }
      this.allowHeader = allowHeader;
    }

    if (experimentalStreamingLambdaPath !== undefined) {
      if (typeof experimentalStreamingLambdaPath !== 'string') {
        throw new Error(
          'The `experimentalStreamingLambdaPath` argument for `Prerender` must be a string.'
        );
      }
      this.experimentalStreamingLambdaPath = experimentalStreamingLambdaPath;
    }

    if (chain !== undefined) {
      if (typeof chain !== 'object') {
        throw new Error(
          'The `chain` argument for `Prerender` must be an object.'
        );
      }

      if (
        !chain.headers ||
        typeof chain.headers !== 'object' ||
        Object.entries(chain.headers).some(
          ([key, value]) => typeof key !== 'string' || typeof value !== 'string'
        )
      ) {
        throw new Error(
          `The \`chain.headers\` argument for \`Prerender\` must be an object with string key/values`
        );
      }

      if (!chain.outputPath || typeof chain.outputPath !== 'string') {
        throw new Error(
          'The `chain.outputPath` argument for `Prerender` must be a string.'
        );
      }

      this.chain = chain;
    }

    if (exposeErrBody === true) {
      this.exposeErrBody = true;
    } else if (
      typeof exposeErrBody !== 'boolean' &&
      typeof exposeErrBody !== 'undefined'
    ) {
      throw new Error(
        `The \`exposeErrBody\` argument for \`Prerender\` must be a boolean.`
      );
    }

    if (partialFallback === true) {
      this.partialFallback = true;
    } else if (
      typeof partialFallback !== 'boolean' &&
      typeof partialFallback !== 'undefined'
    ) {
      throw new Error(
        `The \`partialFallback\` argument for \`Prerender\` must be a boolean.`
      );
    }
  }
}
