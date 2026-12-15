import { createHash } from 'node:crypto';
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { DIGEST_RE, TARGET_PLATFORM } from '../engines/types';

export const OCI_LAYOUT_VERSION = '1.0.0';
export const OCI_INDEX_MEDIA_TYPE = 'application/vnd.oci.image.index.v1+json';
export const OCI_MANIFEST_MEDIA_TYPE =
  'application/vnd.oci.image.manifest.v1+json';
export const DOCKER_MANIFEST_MEDIA_TYPE =
  'application/vnd.docker.distribution.manifest.v2+json';
export const DOCKER_MANIFEST_LIST_MEDIA_TYPE =
  'application/vnd.docker.distribution.manifest.list.v2+json';
export const OCI_CONFIG_MEDIA_TYPE = 'application/vnd.oci.image.config.v1+json';
const DOCKER_CONFIG_MEDIA_TYPE =
  'application/vnd.docker.container.image.v1+json';

const MANIFEST_MEDIA_TYPES = new Set([
  OCI_MANIFEST_MEDIA_TYPE,
  DOCKER_MANIFEST_MEDIA_TYPE,
]);
const INDEX_MEDIA_TYPES = new Set([
  OCI_INDEX_MEDIA_TYPE,
  DOCKER_MANIFEST_LIST_MEDIA_TYPE,
]);
const IMAGE_CONFIG_MEDIA_TYPES = new Set([
  OCI_CONFIG_MEDIA_TYPE,
  DOCKER_CONFIG_MEDIA_TYPE,
]);

export interface OciDescriptor {
  mediaType?: string;
  digest: string;
  size: number;
}

export interface VerifiedOciLayout {
  manifestDigest: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sha256Digest(bytes: Uint8Array | Buffer): string {
  const view =
    bytes instanceof Uint8Array && !Buffer.isBuffer(bytes)
      ? bytes
      : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return `sha256:${createHash('sha256').update(view).digest('hex')}`;
}

export function parseSha256Hex(digest: string): string {
  if (!DIGEST_RE.test(digest)) {
    throw new Error(`Unsupported OCI digest ${JSON.stringify(digest)}.`);
  }
  return digest.slice('sha256:'.length);
}

export function blobPath(layoutDir: string, digest: string): string {
  return join(layoutDir, 'blobs', 'sha256', parseSha256Hex(digest));
}

function assertSafePathSegment(segment: string, imageRef: string): void {
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    segment.includes('/') ||
    segment.includes('\\')
  ) {
    throw new Error(`Invalid image reference for OCI layout: "${imageRef}".`);
  }
}

/**
 * Resolve an image reference to its path inside a CNB `-layout-dir`, matching
 * `github.com/buildpacks/imgutil/layout.ParseRefToPath`.
 */
export function layoutRefPath(layoutDir: string, imageRef: string): string {
  const firstSlash = imageRef.indexOf('/');
  if (firstSlash <= 0 || firstSlash === imageRef.length - 1) {
    throw new Error(`Invalid image reference for OCI layout: "${imageRef}".`);
  }
  const registry = imageRef.slice(0, firstSlash);
  assertSafePathSegment(registry, imageRef);
  const remainder = imageRef.slice(firstSlash + 1);

  const atIndex = remainder.indexOf('@');
  if (atIndex !== -1) {
    const repository = remainder.slice(0, atIndex);
    const digest = remainder.slice(atIndex + 1);
    const repoParts = repository.split('/');
    for (const part of repoParts) {
      assertSafePathSegment(part, imageRef);
    }
    const hex = parseSha256Hex(digest);
    return join(layoutDir, registry, ...repoParts, 'sha256', hex);
  }

  const colonIndex = remainder.lastIndexOf(':');
  if (
    colonIndex <= remainder.lastIndexOf('/') ||
    colonIndex === remainder.length - 1
  ) {
    throw new Error(`Invalid image reference for OCI layout: "${imageRef}".`);
  }
  const repository = remainder.slice(0, colonIndex);
  const tag = remainder.slice(colonIndex + 1);
  const repoParts = repository.split('/');
  for (const part of repoParts) {
    assertSafePathSegment(part, imageRef);
  }
  assertSafePathSegment(tag, imageRef);
  return join(layoutDir, registry, ...repoParts, tag);
}

export function parseDescriptor(value: unknown, label: string): OciDescriptor {
  if (!isRecord(value)) {
    throw new Error(`Invalid OCI ${label} descriptor.`);
  }
  const { mediaType, digest, size } = value;
  if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) {
    throw new Error(`Invalid OCI ${label} digest: ${JSON.stringify(digest)}.`);
  }
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
    throw new Error(`Invalid OCI ${label} size: ${JSON.stringify(size)}.`);
  }
  if (mediaType !== undefined && typeof mediaType !== 'string') {
    throw new Error(`Invalid OCI ${label} mediaType.`);
  }
  return { mediaType, digest, size };
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`OCI layout ${label} is not valid JSON.`);
  }
}

async function readRegularJson(path: string, label: string): Promise<unknown> {
  const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      throw new Error(`OCI layout is missing ${label}.`);
    }
    throw error;
  });
  if (!stats.isFile()) {
    throw new Error(`OCI layout ${label} must be a regular file.`);
  }
  return parseJson(await readFile(path, 'utf8'), label);
}

async function readVerifiedBlob(
  layoutDir: string,
  descriptor: OciDescriptor,
  label: string
): Promise<Buffer> {
  const path = blobPath(layoutDir, descriptor.digest);
  const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      throw new Error(
        `OCI layout is missing ${label} blob ${descriptor.digest}.`
      );
    }
    throw error;
  });
  if (!stats.isFile()) {
    throw new Error(
      `OCI layout ${label} blob ${descriptor.digest} must be a regular file.`
    );
  }
  if (stats.size !== descriptor.size) {
    throw new Error(
      `OCI layout ${label} blob ${descriptor.digest} has size ${stats.size}, expected ${descriptor.size}.`
    );
  }
  const content = await readFile(path);
  if (content.length !== descriptor.size) {
    throw new Error(
      `OCI layout ${label} blob ${descriptor.digest} has size ${content.length}, expected ${descriptor.size}.`
    );
  }
  const actual = sha256Digest(content);
  if (actual !== descriptor.digest) {
    throw new Error(
      `OCI layout ${label} blob ${descriptor.digest} hashes to ${actual}.`
    );
  }
  return content;
}

// Layer bytes aren't hashed here; the build container hashes every layer during
// VHS conversion, so hashing here would read each layer twice.
async function verifyBlobSize(
  layoutDir: string,
  descriptor: OciDescriptor,
  label: string
): Promise<void> {
  const path = blobPath(layoutDir, descriptor.digest);
  const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      throw new Error(
        `OCI layout is missing ${label} blob ${descriptor.digest}.`
      );
    }
    throw error;
  });
  if (!stats.isFile()) {
    throw new Error(
      `OCI layout ${label} blob ${descriptor.digest} must be a regular file.`
    );
  }
  if (stats.size !== descriptor.size) {
    throw new Error(
      `OCI layout ${label} blob ${descriptor.digest} has size ${stats.size}, expected ${descriptor.size}.`
    );
  }
}

async function readVerifiedJson(
  layoutDir: string,
  descriptor: OciDescriptor,
  label: string
): Promise<unknown> {
  const bytes = await readVerifiedBlob(layoutDir, descriptor, label);
  return parseJson(bytes.toString('utf8'), `image ${label}`);
}

function manifestsOf(index: unknown, label: string): unknown[] {
  if (!isRecord(index) || !Array.isArray(index.manifests)) {
    throw new Error(`OCI layout ${label} has no manifests list.`);
  }
  return index.manifests;
}

function platformOf(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { os, architecture } = value;
  return typeof os === 'string' && typeof architecture === 'string'
    ? `${os}/${architecture}`
    : undefined;
}

interface ImageManifest {
  descriptor: OciDescriptor;
  manifestMediaType: string;
  configDigest: string;
  layers: unknown[];
}

interface InspectedOciLayout {
  manifest: OciDescriptor;
  manifestMediaType: string;
  blobDigests: string[];
}

interface ImageSearch {
  layoutDir: string;
  /** Keyed by manifest digest, so an image listed twice counts once. */
  matches: Map<string, ImageManifest>;
  otherPlatforms: Set<string>;
}

async function collectTargetImages(
  search: ImageSearch,
  manifests: unknown[]
): Promise<void> {
  for (const entry of manifests) {
    const descriptor = parseDescriptor(entry, 'manifest');
    // A declared platform settles it without reading the blob, so the blobs
    // of other platforms and of attestations need not be in the layout.
    const declared = platformOf((entry as { platform?: unknown }).platform);
    if (declared && declared !== TARGET_PLATFORM) {
      search.otherPlatforms.add(declared);
      continue;
    }

    const mediaType = descriptor.mediaType ?? '';
    if (INDEX_MEDIA_TYPES.has(mediaType)) {
      const index = await readVerifiedJson(
        search.layoutDir,
        descriptor,
        'index'
      );
      await collectTargetImages(search, manifestsOf(index, 'image index'));
    } else if (MANIFEST_MEDIA_TYPES.has(mediaType)) {
      await collectTargetImage(search, descriptor);
    }
  }
}

async function collectTargetImage(
  search: ImageSearch,
  descriptor: OciDescriptor
): Promise<void> {
  if (search.matches.has(descriptor.digest)) {
    return;
  }

  const manifest = await readVerifiedJson(
    search.layoutDir,
    descriptor,
    'manifest'
  );
  if (!isRecord(manifest)) {
    throw new Error('OCI layout image manifest must be a JSON object.');
  }
  const configDescriptor = parseDescriptor(manifest.config, 'config');
  if (
    configDescriptor.mediaType &&
    !IMAGE_CONFIG_MEDIA_TYPES.has(configDescriptor.mediaType)
  ) {
    return;
  }
  const platform = platformOf(
    await readVerifiedJson(search.layoutDir, configDescriptor, 'config')
  );
  if (platform !== TARGET_PLATFORM) {
    if (platform) {
      search.otherPlatforms.add(platform);
    }
    return;
  }
  if (!Array.isArray(manifest.layers)) {
    throw new Error('OCI layout image manifest is missing layers.');
  }
  search.matches.set(descriptor.digest, {
    descriptor,
    manifestMediaType: descriptor.mediaType ?? OCI_MANIFEST_MEDIA_TYPE,
    configDigest: configDescriptor.digest,
    layers: manifest.layers,
  });
}

async function assertRealDirectory(path: string, label: string): Promise<void> {
  const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      throw new Error(`OCI layout is missing ${label}.`);
    }
    throw error;
  });
  if (!stats.isDirectory()) {
    throw new Error(`OCI layout ${label} must be a directory.`);
  }
}

async function assertNotSymlinkedBlobDir(layoutDir: string): Promise<void> {
  for (const rel of ['blobs', join('blobs', 'sha256')]) {
    const stats = await lstat(join(layoutDir, rel)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      }
    );
    if (stats && !stats.isDirectory()) {
      throw new Error(`OCI layout ${rel} must be a directory.`);
    }
  }
}

async function inspectOciLayout(
  layoutDir: string
): Promise<InspectedOciLayout> {
  const marker = await readRegularJson(
    join(layoutDir, 'oci-layout'),
    'oci-layout'
  );
  if (!isRecord(marker) || marker.imageLayoutVersion !== OCI_LAYOUT_VERSION) {
    throw new Error(
      `Unsupported OCI layout version in "${layoutDir}". Expected "${OCI_LAYOUT_VERSION}".`
    );
  }

  const index = await readRegularJson(
    join(layoutDir, 'index.json'),
    'index.json'
  );
  await assertNotSymlinkedBlobDir(layoutDir);
  const search: ImageSearch = {
    layoutDir,
    matches: new Map(),
    otherPlatforms: new Set(),
  };
  await collectTargetImages(search, manifestsOf(index, 'index.json'));

  const images = [...search.matches.values()];
  if (images.length === 0) {
    // Attestation manifests declare `unknown/unknown`.
    const others = [...search.otherPlatforms].filter(
      platform => platform !== 'unknown/unknown'
    );
    throw new Error(
      `OCI layout has no ${TARGET_PLATFORM} image${
        others.length > 0 ? `; found ${others.join(', ')}` : ''
      }.`
    );
  }
  if (images.length > 1) {
    throw new Error(
      `OCI layout has ${images.length} ${TARGET_PLATFORM} images; expected one.`
    );
  }

  const [{ descriptor, manifestMediaType, configDigest, layers }] = images;
  if (layers.length === 0) {
    throw new Error('OCI layout image manifest has no layers.');
  }
  const blobDigests = new Set<string>([descriptor.digest, configDigest]);
  for (let i = 0; i < layers.length; i++) {
    const layerDescriptor = parseDescriptor(layers[i], `layer[${i}]`);
    await verifyBlobSize(layoutDir, layerDescriptor, `layer[${i}]`);
    blobDigests.add(layerDescriptor.digest);
  }

  return {
    manifest: descriptor,
    manifestMediaType,
    blobDigests: [...blobDigests],
  };
}

/**
 * Verify an OCI image layout holds one linux/amd64 image, and that every blob
 * of that image (manifest, config, and all layers) is present with the
 * expected size. Other platforms, attestations and non-image artifacts are
 * skipped, so a builder that adds them does not fail the build.
 *
 * The CNB lifecycle in `-layout` mode exits 0 even if run-image layer blobs are
 * missing; this check catches incomplete exports before handing the layout to
 * the build container.
 */
export async function verifyOciLayout(
  layoutDir: string
): Promise<VerifiedOciLayout> {
  const { manifest } = await inspectOciLayout(layoutDir);
  return { manifestDigest: manifest.digest };
}

async function moveFile(source: string, destination: string): Promise<void> {
  try {
    await rename(source, destination);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
      throw error;
    }
  }
  await copyFile(source, destination);
  await unlink(source);
}

/**
 * Isolate a verified OCI layout from a CNB `-layout-dir` into `destinationDir`
 * with fresh `oci-layout` and `index.json`. Moves compressed layer blobs as-is
 * (does not unpack tarballs), checks paths against symlinks, and drops
 * unreferenced files since project code can write to the layout mount.
 */
export async function extractVerifiedOciLayout(
  layoutRoot: string,
  imageRef: string,
  destinationDir: string
): Promise<VerifiedOciLayout> {
  const sourceDir = layoutRefPath(layoutRoot, imageRef);
  let current = layoutRoot;
  for (const segment of relative(layoutRoot, sourceDir).split(sep)) {
    current = join(current, segment);
    await assertRealDirectory(current, segment);
  }

  const inspected = await inspectOciLayout(sourceDir);
  await mkdir(join(destinationDir, 'blobs', 'sha256'), { recursive: true });
  for (const digest of inspected.blobDigests) {
    await moveFile(
      blobPath(sourceDir, digest),
      blobPath(destinationDir, digest)
    );
  }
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
          mediaType: inspected.manifestMediaType,
          digest: inspected.manifest.digest,
          size: inspected.manifest.size,
        },
      ],
    })
  );
  return { manifestDigest: inspected.manifest.digest };
}

/**
 * Move an OCI layout directory into place, falling back to a sibling copy +
 * rename when staging and destination live on different filesystems.
 */
export async function moveDirectory(
  sourceDir: string,
  destinationDir: string
): Promise<void> {
  const parentDir = dirname(destinationDir);
  await mkdir(parentDir, { recursive: true });
  try {
    await rename(sourceDir, destinationDir);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
      throw error;
    }
  }

  const tempDir = await mkdtemp(join(parentDir, '.oci-layout-'));
  try {
    await cp(sourceDir, tempDir, { recursive: true });
    await rename(tempDir, destinationDir);
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
  await rm(sourceDir, { recursive: true, force: true });
}
