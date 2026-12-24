import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  blobPath,
  extractVerifiedOciLayout,
  layoutRefPath,
  moveDirectory,
  OCI_INDEX_MEDIA_TYPE,
  OCI_MANIFEST_MEDIA_TYPE,
  verifyOciLayout,
} from '../src/oci-layout/layout';
import {
  gzip,
  manifestDescriptor,
  putJson,
  writeIndex,
  writeValidLayout,
} from './oci-layout-fixture';

describe('layoutRefPath', () => {
  const hex = 'a'.repeat(64);

  it('maps digest references to <dir>/<registry>/<repository>/sha256/<hex>', () => {
    expect(
      layoutRefPath(
        '/var/tmp/layout',
        `vcr.vercel.com/vercel/buildpacks/run-static@sha256:${hex}`
      )
    ).toBe(
      join(
        '/var/tmp/layout',
        'vcr.vercel.com',
        'vercel',
        'buildpacks',
        'run-static',
        'sha256',
        hex
      )
    );
  });

  it('maps tag references to <dir>/<registry>/<repository>/<tag>', () => {
    expect(
      layoutRefPath('/var/tmp/layout', 'localhost/executable:build-123')
    ).toBe(join('/var/tmp/layout', 'localhost', 'executable', 'build-123'));
  });

  it.each([
    'no-registry:latest',
    'vcr.vercel.com/repo-without-tag',
    'vcr.vercel.com/../escape:tag',
    `vcr.vercel.com/repo@sha256:short`,
    'vcr.vercel.com/repo:',
  ])('rejects invalid image reference %s', ref => {
    expect(() => layoutRefPath('/var/tmp/layout', ref)).toThrow();
  });
});

describe('verifyOciLayout', () => {
  // As BuildKit lists one. Its blob is never written: the check must not need it.
  const attestationDescriptor = {
    mediaType: OCI_MANIFEST_MEDIA_TYPE,
    digest: `sha256:${'a'.repeat(64)}`,
    size: 1,
    platform: { os: 'unknown', architecture: 'unknown' },
    annotations: { 'vnd.docker.reference.type': 'attestation-manifest' },
  };
  let workDir: string;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'vercel-oci-layout-test-'));
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('accepts a valid linux/amd64 OCI layout', async () => {
    const layoutDir = join(workDir, 'valid');
    const { manifestDigest } = writeValidLayout(layoutDir, {
      layers: [gzip('base'), gzip('app')],
    });
    await expect(verifyOciLayout(layoutDir)).resolves.toEqual({
      manifestDigest,
    });
  });

  it('rejects a missing or unsupported oci-layout file', async () => {
    const layoutDir = join(workDir, 'bad-marker');
    writeValidLayout(layoutDir);
    await writeFile(
      join(layoutDir, 'oci-layout'),
      JSON.stringify({ imageLayoutVersion: '2.0.0' })
    );
    await expect(verifyOciLayout(layoutDir)).rejects.toThrow(
      'Unsupported OCI layout version'
    );

    await unlink(join(layoutDir, 'oci-layout'));
    await expect(verifyOciLayout(layoutDir)).rejects.toThrow(
      'missing oci-layout'
    );
  });

  it('rejects a layout with no linux/amd64 image', async () => {
    const layoutDir = join(workDir, 'no-image');
    const arm64 = writeValidLayout(layoutDir, { architecture: 'arm64' });
    writeIndex(layoutDir, [
      manifestDescriptor(layoutDir, arm64.manifestDigest),
      attestationDescriptor,
    ]);
    await expect(verifyOciLayout(layoutDir)).rejects.toThrow(
      /OCI layout has no linux\/amd64 image; found linux\/arm64\.$/
    );

    writeIndex(layoutDir, []);
    await expect(verifyOciLayout(layoutDir)).rejects.toThrow(
      'OCI layout has no linux/amd64 image.'
    );
  });

  it('finds the image in a nested index beside an attestation', async () => {
    // What BuildKit exports with its default provenance attestation.
    const layoutDir = join(workDir, 'buildkit');
    const { manifestDigest } = writeValidLayout(layoutDir);
    const nestedIndex = putJson(layoutDir, {
      schemaVersion: 2,
      mediaType: OCI_INDEX_MEDIA_TYPE,
      manifests: [
        manifestDescriptor(layoutDir, manifestDigest, {
          platform: { os: 'linux', architecture: 'amd64' },
        }),
        attestationDescriptor,
      ],
    });
    writeIndex(layoutDir, [
      { mediaType: OCI_INDEX_MEDIA_TYPE, ...nestedIndex },
    ]);

    await expect(verifyOciLayout(layoutDir)).resolves.toEqual({
      manifestDigest,
    });
  });

  it('skips an index declared for another platform without reading it', async () => {
    const layoutDir = join(workDir, 'declared-index');
    const { manifestDigest } = writeValidLayout(layoutDir);
    writeIndex(layoutDir, [
      manifestDescriptor(layoutDir, manifestDigest),
      {
        mediaType: OCI_INDEX_MEDIA_TYPE,
        digest: `sha256:${'b'.repeat(64)}`,
        size: 1,
        platform: { os: 'linux', architecture: 'arm64' },
      },
    ]);

    await expect(verifyOciLayout(layoutDir)).resolves.toEqual({
      manifestDigest,
    });
  });

  it('picks the linux/amd64 image among other platforms', async () => {
    const layoutDir = join(workDir, 'multi-platform');
    const arm64 = writeValidLayout(layoutDir, { architecture: 'arm64' });
    const amd64 = writeValidLayout(layoutDir);
    writeIndex(layoutDir, [
      manifestDescriptor(layoutDir, arm64.manifestDigest),
      manifestDescriptor(layoutDir, amd64.manifestDigest),
      // Listed twice, as an image with two names is.
      manifestDescriptor(layoutDir, amd64.manifestDigest),
    ]);

    await expect(verifyOciLayout(layoutDir)).resolves.toEqual({
      manifestDigest: amd64.manifestDigest,
    });
  });

  it('ignores a manifest that is not an image', async () => {
    const layoutDir = join(workDir, 'artifact');
    const { manifestDigest } = writeValidLayout(layoutDir);
    const artifact = putJson(layoutDir, {
      schemaVersion: 2,
      mediaType: OCI_MANIFEST_MEDIA_TYPE,
      artifactType: 'application/spdx+json',
      config: {
        mediaType: 'application/vnd.oci.empty.v1+json',
        ...putJson(layoutDir, {}),
      },
      layers: [],
    });
    writeIndex(layoutDir, [
      manifestDescriptor(layoutDir, manifestDigest),
      { mediaType: OCI_MANIFEST_MEDIA_TYPE, ...artifact },
    ]);

    await expect(verifyOciLayout(layoutDir)).resolves.toEqual({
      manifestDigest,
    });
  });

  it('rejects a layout with two different linux/amd64 images', async () => {
    const layoutDir = join(workDir, 'ambiguous');
    const first = writeValidLayout(layoutDir, { layers: [gzip('one')] });
    const second = writeValidLayout(layoutDir, { layers: [gzip('two')] });
    writeIndex(layoutDir, [
      manifestDescriptor(layoutDir, first.manifestDigest),
      manifestDescriptor(layoutDir, second.manifestDigest),
    ]);

    await expect(verifyOciLayout(layoutDir)).rejects.toThrow(
      'OCI layout has 2 linux/amd64 images; expected one.'
    );
  });

  it('rejects an index entry whose blob is not an index', async () => {
    const layoutDir = join(workDir, 'not-an-index');
    const { manifestDigest } = writeValidLayout(layoutDir);
    writeIndex(layoutDir, [
      manifestDescriptor(layoutDir, manifestDigest, {
        mediaType: OCI_INDEX_MEDIA_TYPE,
      }),
    ]);

    await expect(verifyOciLayout(layoutDir)).rejects.toThrow(
      'image index has no manifests list'
    );
  });

  it('rejects a missing layer blob even when index.json and manifest exist', async () => {
    const layoutDir = join(workDir, 'missing-layer');
    const { layerDigests } = writeValidLayout(layoutDir, {
      layers: [gzip('base'), gzip('app')],
    });
    await unlink(blobPath(layoutDir, layerDigests[0]));
    await expect(verifyOciLayout(layoutDir)).rejects.toThrow(
      `missing layer[0] blob ${layerDigests[0]}`
    );
  });

  it('rejects a layer blob with the wrong size', async () => {
    const layoutDir = join(workDir, 'bad-layer-size');
    const { layerDigests } = writeValidLayout(layoutDir);
    await writeFile(blobPath(layoutDir, layerDigests[0]), 'truncated');
    await expect(verifyOciLayout(layoutDir)).rejects.toThrow('expected');
  });

  it('rejects a manifest blob whose content does not match its digest', async () => {
    const layoutDir = join(workDir, 'corrupt-manifest');
    const { manifestDigest } = writeValidLayout(layoutDir);
    const path = blobPath(layoutDir, manifestDigest);
    const original = await readFile(path);
    const mutated = new Uint8Array(original);
    mutated[0] = mutated[0] === 0x20 ? 0x0a : 0x20;
    await writeFile(path, mutated);
    await expect(verifyOciLayout(layoutDir)).rejects.toThrow('hashes to');
  });

  it.skipIf(process.platform === 'win32')(
    'rejects a symlinked layer blob',
    async () => {
      const layoutDir = join(workDir, 'symlink-blob');
      const { layerDigests } = writeValidLayout(layoutDir);
      const target = blobPath(layoutDir, layerDigests[0]);
      const outside = join(workDir, 'outside-blob');
      await writeFile(outside, new Uint8Array(await readFile(target)));
      await unlink(target);
      await symlink(outside, target);
      await expect(verifyOciLayout(layoutDir)).rejects.toThrow(
        'must be a regular file'
      );
    }
  );
});

describe('moveDirectory', () => {
  let workDir: string;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'vercel-move-dir-test-'));
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('moves the OCI layout directory into a nested destination', async () => {
    const source = join(workDir, 'src');
    const dest = join(workDir, 'nested', 'func', 'image');
    const { manifestDigest } = writeValidLayout(source);

    await moveDirectory(source, dest);

    await expect(readdir(source)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(verifyOciLayout(dest)).resolves.toEqual({ manifestDigest });
  });
});

describe('extractVerifiedOciLayout', () => {
  let workDir: string;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'vercel-extract-layout-test-'));
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('moves only verified image blobs and writes canonical oci-layout and index.json', async () => {
    const layoutRoot = join(workDir, 'layout');
    const imageRef = 'localhost/app:build';
    const exportedDir = layoutRefPath(layoutRoot, imageRef);
    const destDir = join(workDir, 'staged');
    const duplicate = gzip('shared-layer');
    const { manifestDigest, configDigest, layerDigests } = writeValidLayout(
      exportedDir,
      { layers: [duplicate, gzip('app-layer'), duplicate] }
    );
    // Simulate unreferenced files and a symlink left in the shared layout mount.
    await writeFile(join(exportedDir, 'extra.txt'), 'untrusted');
    await writeFile(
      join(exportedDir, 'blobs', 'sha256', '0'.repeat(64)),
      'unreferenced-blob'
    );
    if (process.platform !== 'win32') {
      const outside = join(workDir, 'secret');
      await writeFile(outside, 'secret');
      await symlink(outside, join(exportedDir, 'leak'));
    }

    await expect(
      extractVerifiedOciLayout(layoutRoot, imageRef, destDir)
    ).resolves.toEqual({ manifestDigest });

    await expect(verifyOciLayout(destDir)).resolves.toEqual({ manifestDigest });
    expect((await readdir(destDir)).sort()).toEqual([
      'blobs',
      'index.json',
      'oci-layout',
    ]);
    const expectedBlobs = [
      ...new Set([manifestDigest, configDigest, ...layerDigests]),
    ]
      .map(d => d.slice('sha256:'.length))
      .sort();
    expect((await readdir(join(destDir, 'blobs', 'sha256'))).sort()).toEqual(
      expectedBlobs
    );
    const index = JSON.parse(
      await readFile(join(destDir, 'index.json'), 'utf8')
    );
    expect(index).toEqual({
      schemaVersion: 2,
      mediaType: OCI_INDEX_MEDIA_TYPE,
      manifests: [
        expect.objectContaining({
          mediaType: OCI_MANIFEST_MEDIA_TYPE,
          digest: manifestDigest,
        }),
      ],
    });
  });

  it.skipIf(process.platform === 'win32')(
    'rejects symlinked directories along the layout path or blobs tree',
    async () => {
      const outside = join(workDir, 'outside');
      writeValidLayout(outside);

      const linkedExportRoot = join(workDir, 'linked-export');
      await mkdir(join(linkedExportRoot, 'localhost', 'app'), {
        recursive: true,
      });
      await symlink(
        outside,
        join(linkedExportRoot, 'localhost', 'app', 'build')
      );
      await expect(
        extractVerifiedOciLayout(
          linkedExportRoot,
          'localhost/app:build',
          join(workDir, 'dest-1')
        )
      ).rejects.toThrow('must be a directory');

      const linkedBlobsRoot = join(workDir, 'linked-blobs');
      const exportedDir = layoutRefPath(linkedBlobsRoot, 'localhost/app:build');
      writeValidLayout(exportedDir);
      await rm(join(exportedDir, 'blobs'), { recursive: true, force: true });
      await symlink(join(outside, 'blobs'), join(exportedDir, 'blobs'));
      await expect(
        extractVerifiedOciLayout(
          linkedBlobsRoot,
          'localhost/app:build',
          join(workDir, 'dest-2')
        )
      ).rejects.toThrow('OCI layout blobs must be a directory.');
    }
  );
});
