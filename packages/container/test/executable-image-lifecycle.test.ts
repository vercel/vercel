import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExecutableImageBuilder } from '../src/executable-image';
import { CONTAINER_OCI_LAYOUT_ENV } from '../src/oci-layout';
import {
  blobPath,
  OCI_CONFIG_MEDIA_TYPE,
  OCI_MANIFEST_MEDIA_TYPE,
  sha256Digest,
  verifyOciLayout,
} from '../src/oci-layout/layout';

const IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64';

/** Minimal ustar tar of regular files, matching a scratch-based run image layer. */
function buildTar(files: { name: string; content: string }[]): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const file of files) {
    const header = Buffer.alloc(512);
    const body = Buffer.from(file.content);
    header.write(file.name, 0, 100);
    header.write('0000644\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write('00000000000\0', 136);
    header.fill(0x20, 148, 156);
    header.write('0', 156);
    header.write('ustar\u000000', 257);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148);
    const padding = new Uint8Array((512 - (body.length % 512)) % 512);
    blocks.push(new Uint8Array(header), new Uint8Array(body), padding);
  }
  blocks.push(new Uint8Array(1024));
  const total = blocks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of blocks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function buildFixtureRunImage() {
  const tar = buildTar([
    { name: 'etc/passwd', content: 'root:x:0:0:root:/root:/sbin/nologin\n' },
    { name: 'etc/group', content: 'root:x:0:\n' },
  ]);
  const layer = gzipSync(tar);
  const layerDigest = sha256Digest(layer);
  const config = Buffer.from(
    JSON.stringify({
      architecture: 'amd64',
      os: 'linux',
      config: {
        Env: ['PATH=/usr/local/bin:/usr/bin:/bin'],
        WorkingDir: '/',
      },
      rootfs: { type: 'layers', diff_ids: [sha256Digest(tar)] },
      history: [{ created_by: 'COPY /etc /etc' }],
    })
  );
  const configDigest = sha256Digest(config);
  const manifest = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: OCI_MANIFEST_MEDIA_TYPE,
      config: {
        mediaType: OCI_CONFIG_MEDIA_TYPE,
        digest: configDigest,
        size: config.length,
      },
      layers: [
        {
          mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
          digest: layerDigest,
          size: layer.length,
        },
      ],
    })
  );
  const manifestDigest = sha256Digest(manifest);
  const blobs = new Map<string, Buffer>([
    [configDigest, config],
    [layerDigest, layer],
  ]);
  return { manifestDigest, manifest, blobs };
}

describe.runIf(IS_LINUX_X64)(
  'ExecutableImageBuilder real CNB lifecycle',
  () => {
    const credentials = {
      username: 'team_fixture',
      token: 'fixture-oidc-token',
    };
    const expectedAuth = `Basic ${Buffer.from(`${credentials.username}:${credentials.token}`).toString('base64')}`;

    let workDir: string;
    let registryServer: Server;
    let registryBaseUrl: string;
    let runImage: string;
    let manifestRequests = 0;

    beforeAll(async () => {
      workDir = await mkdtemp(join(tmpdir(), 'vercel-cnb-real-lifecycle-'));
      const fixture = buildFixtureRunImage();
      runImage = `vcr.vercel.com/vercel/buildpacks/run-static@${fixture.manifestDigest}`;

      registryServer = createServer((req, res) => {
        if (req.headers.authorization !== expectedAuth) {
          res.writeHead(401).end();
          return;
        }
        if (
          req.url ===
          `/v2/vercel/buildpacks/run-static/manifests/${fixture.manifestDigest}`
        ) {
          manifestRequests += 1;
          res.writeHead(200, { 'content-type': OCI_MANIFEST_MEDIA_TYPE });
          res.end(fixture.manifest);
          return;
        }
        const prefix = '/v2/vercel/buildpacks/run-static/blobs/';
        const blob = req.url?.startsWith(prefix)
          ? fixture.blobs.get(req.url.slice(prefix.length))
          : undefined;
        if (blob) {
          res.writeHead(200).end(blob);
          return;
        }
        res.writeHead(404).end();
      });

      await new Promise<void>(resolve =>
        registryServer.listen(0, '127.0.0.1', resolve)
      );
      const { port } = registryServer.address() as AddressInfo;
      registryBaseUrl = `http://127.0.0.1:${port}`;
    });

    afterAll(async () => {
      if (registryServer) {
        await new Promise<void>((resolve, reject) =>
          registryServer.close(err => (err ? reject(err) : resolve()))
        );
      }
      if (workDir) {
        await rm(workDir, { recursive: true, force: true });
      }
    });

    it('runs the real creator in layout mode against a fixture run image and exports every blob', async () => {
      const executableA = join(workDir, 'route-a-server');
      const executableB = join(workDir, 'route-b-server');
      await writeFile(executableA, '#!/bin/sh\necho route-a\n', {
        mode: 0o755,
      });
      await writeFile(executableB, '#!/bin/sh\necho route-b\n', {
        mode: 0o755,
      });

      const prebuiltCnbDir = process.env.VERCEL_TEST_CNB_DIR;
      const builder = await ExecutableImageBuilder.create(
        {
          repository: 'next-go',
          env: { [CONTAINER_OCI_LAYOUT_ENV]: '1' },
        },
        {
          runImage,
          registryBaseUrl,
          resolveRegistryTarget: async () => ({
            token: credentials.token,
            claims: {
              owner_id: credentials.username,
              project_id: 'prj_fixture',
            },
            username: credentials.username,
            fullRepository: 'acme/app/next-go',
            imageRef: 'vcr.vercel.com/acme/app/next-go:build',
          }),
          ...(prebuiltCnbDir
            ? {
                fetchDistribution: async (_group, cnbDir) => {
                  await mkdir(cnbDir, { recursive: true });
                  await cp(
                    join(prebuiltCnbDir, 'lifecycle'),
                    join(cnbDir, 'lifecycle'),
                    { recursive: true }
                  );
                  await cp(
                    join(prebuiltCnbDir, 'buildpacks'),
                    join(cnbDir, 'buildpacks'),
                    { recursive: true }
                  );
                },
              }
            : {}),
        }
      );

      const layoutA = join(workDir, 'out', 'route-a.func', 'image');
      const layoutB = join(workDir, 'out', 'route-b.func', 'image');
      try {
        const resultA = await builder.build({
          executablePath: executableA,
          layoutDir: layoutA,
        });
        const resultB = await builder.build({
          executablePath: executableB,
          layoutDir: layoutB,
        });

        expect(manifestRequests).toBe(1);

        for (const [result, layoutDir] of [
          [resultA, layoutA],
          [resultB, layoutB],
        ] as const) {
          expect(result.kind).toBe('oci-layout');
          if (result.kind !== 'oci-layout') continue;
          expect(result.directory).toBe(layoutDir);

          await expect(verifyOciLayout(layoutDir)).resolves.toEqual({
            manifestDigest: result.manifestDigest,
          });

          const index = JSON.parse(
            await readFile(join(layoutDir, 'index.json'), 'utf8')
          );
          expect(index.manifests).toHaveLength(1);
          expect(index.manifests[0].digest).toBe(result.manifestDigest);

          const manifestBytes = await readFile(
            blobPath(layoutDir, result.manifestDigest)
          );
          expect(sha256Digest(manifestBytes)).toBe(result.manifestDigest);
          const manifest = JSON.parse(manifestBytes.toString('utf8'));
          expect(manifest.layers.length).toBeGreaterThanOrEqual(2);

          const configBytes = await readFile(
            blobPath(layoutDir, manifest.config.digest)
          );
          expect(sha256Digest(configBytes)).toBe(manifest.config.digest);
          const config = JSON.parse(configBytes.toString('utf8'));
          expect(config.os).toBe('linux');
          expect(config.architecture).toBe('amd64');
          expect(config.config.Entrypoint).toEqual(['/cnb/process/web']);
          expect(config.config.User).toBeUndefined();

          for (const layer of manifest.layers) {
            const layerPath = blobPath(layoutDir, layer.digest);
            const stats = await stat(layerPath);
            expect(stats.size).toBe(layer.size);
            const bytes = await readFile(layerPath);
            expect(sha256Digest(bytes)).toBe(layer.digest);
          }
        }
      } finally {
        await builder.close();
      }

      // Confirm exported outputs remain intact after close().
      expect(await readdir(layoutA)).toContain('index.json');
      expect(await readdir(layoutB)).toContain('index.json');
    }, 120_000);
  }
);
