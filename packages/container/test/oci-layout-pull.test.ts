import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OCI_CONFIG_MEDIA_TYPE,
  OCI_INDEX_MEDIA_TYPE,
  OCI_MANIFEST_MEDIA_TYPE,
  sha256Digest,
  verifyOciLayout,
} from '../src/oci-layout/layout';
import { OciRegistryPuller, parseDigestImageRef } from '../src/oci-layout/pull';

interface ServerFixture {
  server: Server;
  baseUrl: string;
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void
): Promise<ServerFixture> {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function stopServer(fixture: ServerFixture | undefined): Promise<void> {
  if (!fixture) return;
  await new Promise<void>((resolve, reject) =>
    fixture.server.close(error => (error ? reject(error) : resolve()))
  );
}

function buildFixtureImage(
  options: { os?: string; architecture?: string } = {}
) {
  const layers = [
    gzipSync(new TextEncoder().encode('base-layer-0')),
    gzipSync(new TextEncoder().encode('base-layer-1')),
  ];
  const layerDescriptors = layers.map(bytes => ({
    mediaType: 'application/vnd.oci.image.layer.v1.tar+zstd',
    digest: sha256Digest(bytes),
    size: bytes.length,
  }));
  const configBytes = Buffer.from(
    JSON.stringify({
      os: options.os ?? 'linux',
      architecture: options.architecture ?? 'amd64',
      config: { Env: ['PATH=/usr/bin:/bin'] },
      rootfs: {
        type: 'layers',
        diff_ids: layerDescriptors.map(layer => layer.digest),
      },
    })
  );
  const configDescriptor = {
    mediaType: OCI_CONFIG_MEDIA_TYPE,
    digest: sha256Digest(configBytes),
    size: configBytes.length,
  };
  const manifestBytes = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: OCI_MANIFEST_MEDIA_TYPE,
      config: configDescriptor,
      layers: layerDescriptors,
    })
  );
  const manifestDigest = sha256Digest(manifestBytes);
  const blobs = new Map<string, Buffer>([
    [configDescriptor.digest, configBytes],
    ...layers.map((bytes, i) => [layerDescriptors[i].digest, bytes] as const),
  ]);
  return {
    manifestDigest,
    manifestBytes,
    configDescriptor,
    layerDescriptors,
    blobs,
  };
}

describe('parseDigestImageRef', () => {
  const digest = `sha256:${'b'.repeat(64)}`;

  it('parses registry, repository, and digest', () => {
    expect(
      parseDigestImageRef(
        `vcr.vercel.com/vercel/buildpacks/run-static@${digest}`
      )
    ).toEqual({
      registry: 'vcr.vercel.com',
      repository: 'vercel/buildpacks/run-static',
      digest,
    });
  });

  it.each([
    'vcr.vercel.com/vercel/buildpacks/run-static:latest',
    'vcr.vercel.com/repo@sha256:not-hex',
    `repo-only@${digest}`,
    `vcr.vercel.com/../bad@${digest}`,
  ])('rejects %s', ref => {
    expect(() => parseDigestImageRef(ref)).toThrow();
  });
});

describe('OciRegistryPuller', () => {
  const credentials = {
    registry: 'vcr.vercel.com',
    username: 'team_test',
    token: 'oidc-secret-token',
  };
  const expectedAuth = `Basic ${Buffer.from(`${credentials.username}:${credentials.token}`).toString('base64')}`;

  let workDir: string;
  let registryServer: ServerFixture | undefined;
  let cdnServer: ServerFixture | undefined;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'vercel-oci-pull-test-'));
  });

  afterEach(async () => {
    await stopServer(registryServer);
    await stopServer(cdnServer);
    registryServer = undefined;
    cdnServer = undefined;
    await rm(workDir, { recursive: true, force: true });
  });

  it('pulls a single-manifest image with Basic auth and writes a verified OCI layout', async () => {
    const fixture = buildFixtureImage();
    const seenAuth: (string | undefined)[] = [];
    const seenPaths: string[] = [];

    registryServer = await startServer((req, res) => {
      seenAuth.push(req.headers.authorization);
      seenPaths.push(req.url ?? '');
      if (req.headers.authorization !== expectedAuth) {
        res.writeHead(401, {
          'www-authenticate': 'Basic realm="Vercel Container Registry"',
        });
        res.end();
        return;
      }
      if (
        req.url ===
        `/v2/vercel/buildpacks/run-static/manifests/${fixture.manifestDigest}`
      ) {
        res.writeHead(200, { 'content-type': OCI_MANIFEST_MEDIA_TYPE });
        res.end(fixture.manifestBytes);
        return;
      }
      const prefix = '/v2/vercel/buildpacks/run-static/blobs/';
      if (req.url?.startsWith(prefix)) {
        const digest = req.url.slice(prefix.length);
        const blob = fixture.blobs.get(digest);
        if (blob) {
          res.writeHead(200, { 'content-type': 'application/octet-stream' });
          res.end(blob);
          return;
        }
      }
      res.writeHead(404).end();
    });

    const dest = join(workDir, 'run-static');
    const puller = new OciRegistryPuller({
      credentials,
      baseUrl: registryServer.baseUrl,
      retryDelayMs: 1,
    });
    const result = await puller.pullToLayout(
      `vcr.vercel.com/vercel/buildpacks/run-static@${fixture.manifestDigest}`,
      dest
    );

    expect(result).toEqual({ manifestDigest: fixture.manifestDigest });
    expect(seenAuth.every(header => header === expectedAuth)).toBe(true);
    expect(seenPaths).toHaveLength(4); // manifest + config + 2 layers
    await expect(verifyOciLayout(dest)).resolves.toEqual({
      manifestDigest: fixture.manifestDigest,
    });
  });

  it('strips the Authorization header when following cross-origin blob redirects', async () => {
    const fixture = buildFixtureImage();
    const cdnAuthHeaders: (string | undefined)[] = [];

    cdnServer = await startServer((req, res) => {
      cdnAuthHeaders.push(req.headers.authorization);
      const digest = (req.url ?? '').replace(/^\//, '');
      const blob = fixture.blobs.get(digest);
      if (!blob) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200).end(blob);
    });

    registryServer = await startServer((req, res) => {
      if (req.headers.authorization !== expectedAuth) {
        res.writeHead(401).end();
        return;
      }
      if (
        req.url ===
        `/v2/vercel/buildpacks/run-static/manifests/${fixture.manifestDigest}`
      ) {
        res.writeHead(200, { 'content-type': OCI_MANIFEST_MEDIA_TYPE });
        res.end(fixture.manifestBytes);
        return;
      }
      const prefix = '/v2/vercel/buildpacks/run-static/blobs/';
      if (req.url?.startsWith(prefix)) {
        const digest = req.url.slice(prefix.length);
        res.writeHead(302, { location: `${cdnServer!.baseUrl}/${digest}` });
        res.end();
        return;
      }
      res.writeHead(404).end();
    });

    const dest = join(workDir, 'redirected');
    const puller = new OciRegistryPuller({
      credentials,
      baseUrl: registryServer.baseUrl,
      retryDelayMs: 1,
    });
    await puller.pullToLayout(
      `vcr.vercel.com/vercel/buildpacks/run-static@${fixture.manifestDigest}`,
      dest
    );

    expect(cdnAuthHeaders).toEqual([undefined, undefined, undefined]);
    await expect(verifyOciLayout(dest)).resolves.toEqual({
      manifestDigest: fixture.manifestDigest,
    });
  });

  it('retries transient 503 responses and succeeds', async () => {
    const fixture = buildFixtureImage();
    let manifestAttempts = 0;

    registryServer = await startServer((req, res) => {
      if (
        req.url ===
        `/v2/vercel/buildpacks/run-static/manifests/${fixture.manifestDigest}`
      ) {
        manifestAttempts += 1;
        if (manifestAttempts < 2) {
          res.writeHead(503).end();
          return;
        }
        res.writeHead(200).end(fixture.manifestBytes);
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

    const dest = join(workDir, 'retried');
    const puller = new OciRegistryPuller({
      credentials,
      baseUrl: registryServer.baseUrl,
      retryDelayMs: 1,
    });
    await puller.pullToLayout(
      `vcr.vercel.com/vercel/buildpacks/run-static@${fixture.manifestDigest}`,
      dest
    );

    expect(manifestAttempts).toBe(2);
    await expect(verifyOciLayout(dest)).resolves.toEqual({
      manifestDigest: fixture.manifestDigest,
    });
  });

  it('retries a blob whose connection drops after the headers and succeeds', async () => {
    const fixture = buildFixtureImage();
    const droppedDigest = fixture.layerDescriptors[0].digest;
    let droppedAttempts = 0;

    registryServer = await startServer((req, res) => {
      if (
        req.url ===
        `/v2/vercel/buildpacks/run-static/manifests/${fixture.manifestDigest}`
      ) {
        res.writeHead(200).end(fixture.manifestBytes);
        return;
      }
      const prefix = '/v2/vercel/buildpacks/run-static/blobs/';
      const digest = req.url?.startsWith(prefix)
        ? req.url.slice(prefix.length)
        : undefined;
      const blob = digest ? fixture.blobs.get(digest) : undefined;
      if (!blob) {
        res.writeHead(404).end();
        return;
      }
      droppedAttempts += digest === droppedDigest ? 1 : 0;
      if (digest === droppedDigest && droppedAttempts === 1) {
        // Promise the whole blob, send part of it, then reset the connection.
        res.writeHead(200, { 'content-length': String(blob.length) });
        res.write(blob.subarray(0, 4), () => res.destroy());
        return;
      }
      res.writeHead(200).end(blob);
    });

    const dest = join(workDir, 'dropped');
    const puller = new OciRegistryPuller({
      credentials,
      baseUrl: registryServer.baseUrl,
      retryDelayMs: 1,
    });
    await puller.pullToLayout(
      `vcr.vercel.com/vercel/buildpacks/run-static@${fixture.manifestDigest}`,
      dest
    );

    expect(droppedAttempts).toBe(2);
    await expect(verifyOciLayout(dest)).resolves.toEqual({
      manifestDigest: fixture.manifestDigest,
    });
  });

  it('fails immediately on 401 without retrying', async () => {
    const fixture = buildFixtureImage();
    let attempts = 0;
    registryServer = await startServer((_req, res) => {
      attempts += 1;
      res.writeHead(401).end();
    });

    const puller = new OciRegistryPuller({
      credentials,
      baseUrl: registryServer.baseUrl,
      retryDelayMs: 1,
    });
    await expect(
      puller.pullToLayout(
        `vcr.vercel.com/vercel/buildpacks/run-static@${fixture.manifestDigest}`,
        join(workDir, 'unauth')
      )
    ).rejects.toThrow('Authentication to vcr.vercel.com as "team_test"');
    expect(attempts).toBe(1);
  });

  it('rejects an image index instead of a single manifest', async () => {
    const indexBytes = Buffer.from(
      JSON.stringify({
        schemaVersion: 2,
        mediaType: OCI_INDEX_MEDIA_TYPE,
        manifests: [
          {
            mediaType: OCI_MANIFEST_MEDIA_TYPE,
            digest: `sha256:${'c'.repeat(64)}`,
            size: 100,
          },
        ],
      })
    );
    const indexDigest = sha256Digest(indexBytes);

    registryServer = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': OCI_INDEX_MEDIA_TYPE });
      res.end(indexBytes);
    });

    const puller = new OciRegistryPuller({
      credentials,
      baseUrl: registryServer.baseUrl,
      retryDelayMs: 1,
    });
    await expect(
      puller.pullToLayout(
        `vcr.vercel.com/vercel/buildpacks/run-static@${indexDigest}`,
        join(workDir, 'index')
      )
    ).rejects.toThrow('single linux/amd64 image manifest, not an image index');
  });

  it('rejects a corrupt blob and cleans up the destination directory', async () => {
    const fixture = buildFixtureImage();
    const badLayerDigest = fixture.layerDescriptors[0].digest;

    registryServer = await startServer((req, res) => {
      if (
        req.url ===
        `/v2/vercel/buildpacks/run-static/manifests/${fixture.manifestDigest}`
      ) {
        res.writeHead(200).end(fixture.manifestBytes);
        return;
      }
      const prefix = '/v2/vercel/buildpacks/run-static/blobs/';
      if (req.url?.startsWith(prefix)) {
        const digest = req.url.slice(prefix.length);
        const blob = fixture.blobs.get(digest);
        if (blob) {
          if (digest === badLayerDigest) {
            // Same length, wrong contents -> fails digest verification.
            const corrupted = Buffer.alloc(blob.length, 0xff);
            res.writeHead(200).end(corrupted);
            return;
          }
          res.writeHead(200).end(blob);
          return;
        }
      }
      res.writeHead(404).end();
    });

    const dest = join(workDir, 'corrupt');
    const puller = new OciRegistryPuller({
      credentials,
      baseUrl: registryServer.baseUrl,
      retryDelayMs: 1,
    });
    await expect(
      puller.pullToLayout(
        `vcr.vercel.com/vercel/buildpacks/run-static@${fixture.manifestDigest}`,
        dest
      )
    ).rejects.toThrow(`Blob digest mismatch`);
    await expect(readdir(dest)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('waits for in-flight blobs before cleaning up after a failed blob', async () => {
    const fixture = buildFixtureImage();
    const [missingDigest, slowDigest] = fixture.layerDescriptors.map(
      layer => layer.digest
    );
    let slowBlobSent = false;

    registryServer = await startServer((req, res) => {
      if (
        req.url ===
        `/v2/vercel/buildpacks/run-static/manifests/${fixture.manifestDigest}`
      ) {
        res.writeHead(200).end(fixture.manifestBytes);
        return;
      }
      const prefix = '/v2/vercel/buildpacks/run-static/blobs/';
      const digest = req.url?.startsWith(prefix)
        ? req.url.slice(prefix.length)
        : undefined;
      const blob = digest ? fixture.blobs.get(digest) : undefined;
      if (!blob || digest === missingDigest) {
        res.writeHead(404).end();
        return;
      }
      if (digest === slowDigest) {
        setTimeout(() => {
          res.writeHead(200).end(blob, () => {
            slowBlobSent = true;
          });
        }, 100);
        return;
      }
      res.writeHead(200).end(blob);
    });

    const dest = join(workDir, 'partial-failure');
    const puller = new OciRegistryPuller({
      credentials,
      baseUrl: registryServer.baseUrl,
      retryDelayMs: 1,
    });
    await expect(
      puller.pullToLayout(
        `vcr.vercel.com/vercel/buildpacks/run-static@${fixture.manifestDigest}`,
        dest
      )
    ).rejects.toThrow('HTTP 404');
    expect(slowBlobSent).toBe(true);
    await expect(readdir(dest)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a manifest digest mismatch', async () => {
    const fixture = buildFixtureImage();
    const wrongDigest = `sha256:${'0'.repeat(64)}`;
    registryServer = await startServer((_req, res) => {
      res.writeHead(200).end(fixture.manifestBytes);
    });

    const puller = new OciRegistryPuller({
      credentials,
      baseUrl: registryServer.baseUrl,
      retryDelayMs: 1,
    });
    await expect(
      puller.pullToLayout(
        `vcr.vercel.com/vercel/buildpacks/run-static@${wrongDigest}`,
        join(workDir, 'wrong-digest')
      )
    ).rejects.toThrow('Manifest digest mismatch');
  });

  it('rejects a non-linux/amd64 run image and cleans up', async () => {
    const fixture = buildFixtureImage({ os: 'linux', architecture: 'arm64' });
    registryServer = await startServer((req, res) => {
      if (
        req.url ===
        `/v2/vercel/buildpacks/run-static/manifests/${fixture.manifestDigest}`
      ) {
        res.writeHead(200).end(fixture.manifestBytes);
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

    const dest = join(workDir, 'arm64');
    const puller = new OciRegistryPuller({
      credentials,
      baseUrl: registryServer.baseUrl,
      retryDelayMs: 1,
    });
    await expect(
      puller.pullToLayout(
        `vcr.vercel.com/vercel/buildpacks/run-static@${fixture.manifestDigest}`,
        dest
      )
    ).rejects.toThrow('must target linux/amd64');
    await expect(readdir(dest)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
