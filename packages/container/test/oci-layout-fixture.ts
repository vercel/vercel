import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  blobPath,
  OCI_CONFIG_MEDIA_TYPE,
  OCI_INDEX_MEDIA_TYPE,
  OCI_LAYOUT_VERSION,
  OCI_MANIFEST_MEDIA_TYPE,
  sha256Digest,
} from '../src/oci-layout/layout';

// Synchronous, so a mocked `spawn` can write a layout the way the command it
// stands in for would.

export interface LayoutFixtureOptions {
  os?: string;
  architecture?: string;
  layers?: Uint8Array[];
  manifestMediaType?: string;
}

export const utf8 = (text: string) => new TextEncoder().encode(text);
export const gzip = (text: string) => new Uint8Array(gzipSync(utf8(text)));

export function putBlob(dir: string, bytes: Uint8Array) {
  const digest = sha256Digest(bytes);
  const path = blobPath(dir, digest);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return { digest, size: bytes.byteLength };
}

export const putJson = (dir: string, value: unknown) =>
  putBlob(dir, utf8(JSON.stringify(value)));

export function manifestDescriptor(dir: string, digest: string, extra = {}) {
  const size = readFileSync(blobPath(dir, digest)).byteLength;
  return { mediaType: OCI_MANIFEST_MEDIA_TYPE, digest, size, ...extra };
}

export function writeIndex(dir: string, manifests: unknown[]) {
  writeFileSync(
    join(dir, 'index.json'),
    JSON.stringify({
      schemaVersion: 2,
      mediaType: OCI_INDEX_MEDIA_TYPE,
      manifests,
    })
  );
}

export function writeValidLayout(
  dir: string,
  options: LayoutFixtureOptions = {}
): { manifestDigest: string; configDigest: string; layerDigests: string[] } {
  const layers = (options.layers ?? [gzip('layer-0')]).map(payload => ({
    mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
    ...putBlob(dir, payload),
  }));
  const config = putJson(dir, {
    os: options.os ?? 'linux',
    architecture: options.architecture ?? 'amd64',
    config: { Entrypoint: ['/cnb/process/web'] },
    rootfs: { type: 'layers', diff_ids: layers.map(layer => layer.digest) },
  });
  const manifestMediaType =
    options.manifestMediaType ?? OCI_MANIFEST_MEDIA_TYPE;
  const manifest = putJson(dir, {
    schemaVersion: 2,
    mediaType: manifestMediaType,
    config: { mediaType: OCI_CONFIG_MEDIA_TYPE, ...config },
    layers,
  });

  writeFileSync(
    join(dir, 'oci-layout'),
    JSON.stringify({ imageLayoutVersion: OCI_LAYOUT_VERSION })
  );
  writeIndex(dir, [{ mediaType: manifestMediaType, ...manifest }]);

  return {
    manifestDigest: manifest.digest,
    configDigest: config.digest,
    layerDigests: layers.map(layer => layer.digest),
  };
}
