import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { BuildahClient } from '../clients/buildah';
import {
  blobPath,
  OCI_CONFIG_MEDIA_TYPE,
  OCI_INDEX_MEDIA_TYPE,
  OCI_LAYOUT_VERSION,
  OCI_MANIFEST_MEDIA_TYPE,
  type OciDescriptor,
  sha256Digest,
} from '../oci-layout/layout';
import { warn } from '../util';

/** Set to `1` to export OCI layouts with {@link BuildahSquashExporter}. */
export const BUILDAH_SQUASH_EXPORT_FLAG = 'VERCEL_BUILDAH_SQUASH_EXPORT';

const ZSTD_LAYER_MEDIA_TYPE = 'application/vnd.oci.image.layer.v1.tar+zstd';

// The same files must give the same bytes, so that an unchanged image keeps
// its manifest digest.
const TAR_ARGS = [
  '--create',
  '--file=-',
  '--format=posix',
  '--pax-option=exthdr.name=%d/PaxHeaders/%f,delete=atime,delete=ctime',
  '--sort=name',
  '--numeric-owner',
  '--one-file-system',
  '--no-acls',
  '--no-selinux',
  '--xattrs',
  // The xattrs that Buildah writes to a layer.
  '--xattrs-include=security.capability',
  '--xattrs-include=security.ima',
  '--xattrs-include=user.*',
  '--xattrs-exclude=user.overlay.*',
];

// zstd's output depends on its number of workers.
const ZSTD_ARGS = ['-3', '-T4', '--quiet', '--stdout'];

interface SquashedLayer {
  diffId: string;
  descriptor: OciDescriptor;
}

/**
 * Exports an image as an OCI layout with one layer: the image's mounted root
 * filesystem, streamed through tar and zstd. `buildah push` writes each layer
 * to a temporary file before it compresses it, which doubles the disk I/O.
 */
export class BuildahSquashExporter {
  constructor(private readonly client: BuildahClient) {}

  async export(imageRef: string, layoutDir: string): Promise<void> {
    const inspected = await this.buildah(
      'inspect',
      '--type',
      'image',
      '--format',
      '{{json .OCIv1}}',
      '--',
      imageRef
    );
    const config = JSON.parse(inspected) as Record<string, unknown>;
    const container = await this.buildah(
      'from',
      '--pull=never',
      '--',
      imageRef
    );
    let layer: SquashedLayer;
    try {
      const rootfs = await this.buildah('mount', '--', container);
      layer = await this.writeLayer(rootfs, layoutDir);
    } finally {
      await this.buildah('rm', '--', container).catch((error: Error) =>
        warn(
          `could not remove Buildah container ${container}, and the Buildah store cache can't be saved while it exists: ${error.message}`
        )
      );
    }

    const configDescriptor = await writeJsonBlob(
      layoutDir,
      OCI_CONFIG_MEDIA_TYPE,
      {
        ...config,
        rootfs: { type: 'layers', diff_ids: [layer.diffId] },
        history: [{ created: config.created, created_by: 'squashed layers' }],
      }
    );
    const manifest = await writeJsonBlob(layoutDir, OCI_MANIFEST_MEDIA_TYPE, {
      schemaVersion: 2,
      mediaType: OCI_MANIFEST_MEDIA_TYPE,
      config: configDescriptor,
      layers: [layer.descriptor],
    });
    await writeFile(
      join(layoutDir, 'oci-layout'),
      JSON.stringify({ imageLayoutVersion: OCI_LAYOUT_VERSION })
    );
    await writeFile(
      join(layoutDir, 'index.json'),
      JSON.stringify({
        schemaVersion: 2,
        mediaType: OCI_INDEX_MEDIA_TYPE,
        manifests: [manifest],
      })
    );
  }

  /** Streams tar through zstd into a blob, hashing both sides of zstd. */
  private async writeLayer(
    rootfs: string,
    layoutDir: string
  ): Promise<SquashedLayer> {
    const blobs = join(layoutDir, 'blobs', 'sha256');
    await mkdir(blobs, { recursive: true });
    // The top-level entries rather than `.`: the root directory is new with
    // every container, so its times would change the bytes.
    const entries = (await readdir(rootfs)).sort();
    const tar = spawn(
      'tar',
      [...TAR_ARGS, '--directory', rootfs, '--', ...entries],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        // A project's TAR_OPTIONS would change what tar archives.
        env: { ...process.env, LC_ALL: 'C', TAR_OPTIONS: undefined },
      }
    );
    const zstd = spawn('zstd', ZSTD_ARGS, { stdio: ['pipe', 'pipe', 'pipe'] });
    const tarHash = createHash('sha256');
    const blobHash = createHash('sha256');
    let size = 0;
    const partial = join(blobs, 'layer.partial');

    // Every stage is awaited, so that tar has let go of the mount before the
    // container is removed. A stage that fails closes its pipes, which ends
    // the others. In this order, the first failure is the cause.
    const stages = await Promise.allSettled([
      pipeline(
        zstd.stdout,
        tap(chunk => {
          blobHash.update(chunk);
          size += chunk.length;
        }),
        createWriteStream(partial)
      ),
      exited(zstd, 'zstd'),
      exited(tar, 'tar'),
      pipeline(
        tar.stdout,
        tap(chunk => tarHash.update(chunk)),
        zstd.stdin
      ),
    ]);
    for (const stage of stages) {
      if (stage.status === 'rejected') throw stage.reason;
    }

    const digest = `sha256:${blobHash.digest('hex')}`;
    await rename(partial, blobPath(layoutDir, digest));
    return {
      diffId: `sha256:${tarHash.digest('hex')}`,
      descriptor: { mediaType: ZSTD_LAYER_MEDIA_TYPE, digest, size },
    };
  }

  private async buildah(...args: string[]): Promise<string> {
    const { stdout } = await this.client.run(args, { quiet: true });
    return stdout.trim();
  }
}

/** Passes a stream through, showing each chunk to `observe`. */
function tap(observe: (chunk: Uint8Array) => void): Transform {
  return new Transform({
    transform(chunk: Uint8Array, _encoding, callback) {
      observe(chunk);
      callback(null, chunk);
    },
  });
}

/** Rejects with the end of the child's stderr unless it exits with 0. */
function exited(child: ChildProcess, name: string): Promise<void> {
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk;
  });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      const detail = stderr.trim().split('\n').slice(-5).join('\n');
      reject(
        new Error(`${name} exited with ${signal ?? `code ${code}`}\n${detail}`)
      );
    });
  });
}

async function writeJsonBlob(
  layoutDir: string,
  mediaType: string,
  document: unknown
): Promise<OciDescriptor> {
  const bytes = new TextEncoder().encode(JSON.stringify(document));
  const digest = sha256Digest(bytes);
  await writeFile(blobPath(layoutDir, digest), bytes);
  return { mediaType, digest, size: bytes.length };
}
