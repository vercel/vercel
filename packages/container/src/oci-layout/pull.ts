import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RegistryCredentials } from '../engines/types';
import { DIGEST_RE, VCR_REGISTRY } from '../engines/types';
import { formatVcrAuthError } from '../oidc';
import { DEFAULT_VCR_REGISTRY, debug, delay, settleAll } from '../util';
import {
  blobPath,
  DOCKER_MANIFEST_LIST_MEDIA_TYPE,
  DOCKER_MANIFEST_MEDIA_TYPE,
  isRecord,
  OCI_INDEX_MEDIA_TYPE,
  OCI_LAYOUT_VERSION,
  OCI_MANIFEST_MEDIA_TYPE,
  type OciDescriptor,
  parseDescriptor,
  parseSha256Hex,
  sha256Digest,
} from './layout';

const MANIFEST_ACCEPT_HEADER = [
  OCI_MANIFEST_MEDIA_TYPE,
  DOCKER_MANIFEST_MEDIA_TYPE,
  OCI_INDEX_MEDIA_TYPE,
  DOCKER_MANIFEST_LIST_MEDIA_TYPE,
].join(', ');

const PULL_ATTEMPTS = 3;
const PULL_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;

export interface ParsedDigestImageRef {
  registry: string;
  repository: string;
  digest: string;
}

export function parseDigestImageRef(imageRef: string): ParsedDigestImageRef {
  const atIndex = imageRef.indexOf('@');
  if (atIndex === -1) {
    throw new Error(
      `Expected a digest-pinned image reference, got "${imageRef}".`
    );
  }
  const namePart = imageRef.slice(0, atIndex);
  const digest = imageRef.slice(atIndex + 1);
  if (!DIGEST_RE.test(digest)) {
    throw new Error(
      `Expected a sha256 digest in image reference "${imageRef}".`
    );
  }
  const firstSlash = namePart.indexOf('/');
  if (firstSlash <= 0 || firstSlash === namePart.length - 1) {
    throw new Error(
      `Expected "<registry>/<repository>@sha256:..." image reference, got "${imageRef}".`
    );
  }
  const registry = namePart.slice(0, firstSlash);
  const repository = namePart.slice(firstSlash + 1);
  if (
    repository
      .split('/')
      .some(segment => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(`Invalid repository in image reference "${imageRef}".`);
  }
  return { registry, repository, digest };
}

function describeFetchError(error: unknown): string {
  const err = error as Error & { cause?: { message?: string } };
  const cause = err.cause?.message;
  return cause ? `${err.message} (${cause})` : err.message;
}

interface RegistryRequest {
  url: string;
  baseOrigin: string;
  requireHttps: boolean;
  authorization: string;
  accept?: string;
  registry: string;
  label: string;
}

export interface OciRegistryPullerOptions {
  credentials: RegistryCredentials;
  /** Override registry base URL (defaults to `https://${registry}`), for tests. */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  retryDelayMs?: number;
}

/**
 * Pulls a digest-pinned single-manifest linux/amd64 image from an OCI registry
 * over HTTPS and writes it as a verified OCI image layout on disk.
 */
export class OciRegistryPuller {
  private readonly fetchImpl: typeof fetch;
  private readonly retryDelayMs: number;

  constructor(private readonly options: OciRegistryPullerOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.retryDelayMs = options.retryDelayMs ?? 500;
  }

  async pullToLayout(
    imageRef: string,
    destinationDir: string
  ): Promise<{ manifestDigest: string }> {
    const parsed = parseDigestImageRef(imageRef);
    if (parsed.registry !== this.options.credentials.registry) {
      throw new Error(
        `Registry credentials for ${this.options.credentials.registry} cannot be used to pull from ${parsed.registry}.`
      );
    }
    const baseUrl = (
      this.options.baseUrl ?? `https://${parsed.registry}`
    ).replace(/\/+$/, '');
    const baseOrigin = new URL(baseUrl).origin;
    const requireHttps = new URL(baseUrl).protocol === 'https:';
    const authorization = `Basic ${Buffer.from(
      `${this.options.credentials.username}:${this.options.credentials.token}`
    ).toString('base64')}`;

    const manifestUrl = `${baseUrl}/v2/${parsed.repository}/manifests/${parsed.digest}`;
    const manifestBytes = await this.fetchBytes({
      url: manifestUrl,
      baseOrigin,
      requireHttps,
      authorization,
      accept: MANIFEST_ACCEPT_HEADER,
      registry: parsed.registry,
      label: `manifest ${imageRef}`,
    });

    const actualManifestDigest = sha256Digest(manifestBytes);
    if (actualManifestDigest !== parsed.digest) {
      throw new Error(
        `Manifest digest mismatch for ${imageRef}: expected ${parsed.digest}, received ${actualManifestDigest}.`
      );
    }

    let manifest: unknown;
    try {
      manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
    } catch {
      throw new Error(`Manifest for ${imageRef} is not valid JSON.`);
    }
    if (!isRecord(manifest)) {
      throw new Error(`Manifest for ${imageRef} must be a JSON object.`);
    }
    if (
      Array.isArray(manifest.manifests) &&
      (!manifest.config || !Array.isArray(manifest.layers))
    ) {
      throw new Error(
        `Expected ${imageRef} to resolve to a single linux/amd64 image manifest, not an image index.`
      );
    }
    if (!Array.isArray(manifest.layers) || manifest.layers.length === 0) {
      throw new Error(`Manifest for ${imageRef} has no layers.`);
    }

    const configDescriptor = parseDescriptor(manifest.config, 'config');
    const layerDescriptors = manifest.layers.map((layer, index) =>
      parseDescriptor(layer, `layer[${index}]`)
    );

    const blobsDir = join(destinationDir, 'blobs', 'sha256');
    await mkdir(blobsDir, { recursive: true, mode: 0o755 });
    try {
      await writeFile(
        join(blobsDir, parseSha256Hex(parsed.digest)),
        manifestBytes
      );

      const fetchBlob = async (
        descriptor: OciDescriptor,
        label: string
      ): Promise<void> => {
        const written = await this.fetchToFile(
          {
            url: `${baseUrl}/v2/${parsed.repository}/blobs/${descriptor.digest}`,
            baseOrigin,
            requireHttps,
            authorization,
            registry: parsed.registry,
            label: `${label} ${descriptor.digest}`,
          },
          blobPath(destinationDir, descriptor.digest)
        );
        if (written.size !== descriptor.size) {
          throw new Error(
            `Blob size mismatch for ${label} ${descriptor.digest}: expected ${descriptor.size}, received ${written.size}.`
          );
        }
        if (written.digest !== descriptor.digest) {
          throw new Error(
            `Blob digest mismatch for ${label} ${descriptor.digest}: received ${written.digest}.`
          );
        }
      };

      const uniqueLayers = new Map<string, OciDescriptor>();
      for (const layer of layerDescriptors) {
        if (!uniqueLayers.has(layer.digest)) {
          uniqueLayers.set(layer.digest, layer);
        }
      }

      await settleAll([
        fetchBlob(configDescriptor, 'config'),
        ...[...uniqueLayers.values()].map((layer, index) =>
          fetchBlob(layer, `layer[${index}]`)
        ),
      ]);

      let config: unknown;
      try {
        config = JSON.parse(
          await readFile(
            blobPath(destinationDir, configDescriptor.digest),
            'utf8'
          )
        );
      } catch {
        throw new Error(`Config blob for ${imageRef} is not valid JSON.`);
      }
      if (
        !isRecord(config) ||
        config.os !== 'linux' ||
        config.architecture !== 'amd64'
      ) {
        throw new Error(
          `Run image ${imageRef} must target linux/amd64, found ${JSON.stringify(
            isRecord(config) ? `${config.os}/${config.architecture}` : config
          )}.`
        );
      }

      const manifestMediaType =
        typeof manifest.mediaType === 'string'
          ? manifest.mediaType
          : OCI_MANIFEST_MEDIA_TYPE;
      await writeFile(
        join(destinationDir, 'oci-layout'),
        JSON.stringify({ imageLayoutVersion: OCI_LAYOUT_VERSION })
      );
      await writeFile(
        join(destinationDir, 'index.json'),
        JSON.stringify({
          schemaVersion: 2,
          mediaType: OCI_INDEX_MEDIA_TYPE,
          manifests: [
            {
              mediaType: manifestMediaType,
              digest: parsed.digest,
              size: manifestBytes.byteLength,
            },
          ],
        })
      );
      return { manifestDigest: parsed.digest };
    } catch (error) {
      await rm(destinationDir, { recursive: true, force: true });
      throw error;
    }
  }

  private fetchBytes(request: RegistryRequest): Promise<Uint8Array> {
    return this.fetchWithRetries(
      request,
      async response => new Uint8Array(await response.arrayBuffer())
    );
  }

  /** Streams a blob into `path`, hashing it on the way, and returns its size and digest. */
  private fetchToFile(
    request: RegistryRequest,
    path: string
  ): Promise<{ size: number; digest: string }> {
    return this.fetchWithRetries(request, async response => {
      const hash = createHash('sha256');
      let size = 0;
      // `w` truncates whatever an interrupted earlier attempt wrote.
      const file = await open(path, 'w');
      try {
        if (response.body) {
          for await (const chunk of response.body) {
            hash.update(chunk);
            size += chunk.byteLength;
            await file.write(chunk);
          }
        }
      } finally {
        await file.close();
      }
      return { size, digest: `sha256:${hash.digest('hex')}` };
    });
  }

  /**
   * GETs `request.url`, retrying network errors, 429 and 5xx responses.
   * `readBody` runs inside the retry, so a connection that drops while the
   * body streams is retried like one that drops before the headers arrive.
   */
  private async fetchWithRetries<T>(
    request: RegistryRequest,
    readBody: (response: Response) => Promise<T>
  ): Promise<T> {
    let lastError = `Failed to pull ${request.label}.`;

    for (let attempt = 1; attempt <= PULL_ATTEMPTS; attempt++) {
      debug(`registry pull (${attempt}/${PULL_ATTEMPTS}): GET ${request.url}`);
      try {
        const response = await this.fetchFollowingRedirects(
          request.url,
          request.baseOrigin,
          request.requireHttps,
          request.authorization,
          request.accept
        );
        if (response.ok) {
          return await readBody(response);
        }
        if (response.status === 401 || response.status === 403) {
          throw new NonRetryablePullError(
            // Buildpack images stay on DEFAULT_VCR_REGISTRY even if VERCEL_VCR_REGISTRY is set.
            request.registry === VCR_REGISTRY ||
              request.registry === DEFAULT_VCR_REGISTRY
              ? formatVcrAuthError(
                  request.registry,
                  this.options.credentials.username,
                  `HTTP ${response.status} pulling ${request.label}.`
                )
              : `Registry authentication failed pulling ${request.label}: HTTP ${response.status}.`
          );
        }
        lastError = `Failed to pull ${request.label}: HTTP ${response.status}.`;
        if (response.status !== 429 && response.status < 500) {
          throw new NonRetryablePullError(lastError);
        }
      } catch (error) {
        if (error instanceof NonRetryablePullError) {
          throw error;
        }
        lastError = `Failed to pull ${request.label}: ${describeFetchError(error)}`;
      }

      if (attempt < PULL_ATTEMPTS) {
        await delay(this.retryDelayMs * 2 ** (attempt - 1));
      }
    }

    throw new Error(lastError);
  }

  private async fetchFollowingRedirects(
    initialUrl: string,
    baseOrigin: string,
    requireHttps: boolean,
    authorization: string,
    accept?: string
  ): Promise<Response> {
    let currentUrl = new URL(initialUrl);

    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      const headers: Record<string, string> = {};
      // Only send registry credentials to the registry's own origin; blob
      // redirects often point to pre-signed object storage URLs.
      if (currentUrl.origin === baseOrigin) {
        headers.authorization = authorization;
      }
      if (accept) {
        headers.accept = accept;
      }

      const response = await this.fetchImpl(currentUrl.href, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(PULL_TIMEOUT_MS),
      });

      if (response.status < 300 || response.status >= 400) {
        return response;
      }
      const location = response.headers.get('location');
      if (!location) {
        return response;
      }
      if (redirects === MAX_REDIRECTS) {
        throw new NonRetryablePullError(
          `Too many redirects pulling ${initialUrl}.`
        );
      }

      const nextUrl = new URL(location, currentUrl);
      if (requireHttps && nextUrl.protocol !== 'https:') {
        throw new NonRetryablePullError(
          `Refusing insecure redirect to ${nextUrl.protocol} while pulling from HTTPS registry.`
        );
      }
      currentUrl = nextUrl;
    }

    throw new NonRetryablePullError(
      `Too many redirects pulling ${initialUrl}.`
    );
  }
}

class NonRetryablePullError extends Error {}
