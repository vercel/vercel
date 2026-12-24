import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { deploy } from '../src/deploy';
import { upload } from '../src/upload';
import { GzipRequestBodies } from '../src/utils/gzip-request-body';
import type { FilesMap } from '../src/utils/hashes';
import type { DeploymentOptions, VercelClientOptions } from '../src/types';

interface Received {
  url: string;
  headers: IncomingHttpHeaders;
  /** The byte length of the body as sent. */
  bytes: number;
  /** The body, after decompression when it was sent as gzip. */
  text: string;
}

type Reply =
  | { status: number; body: unknown; headers?: Record<string, string> }
  | 'reset';

const ACCEPTS_GZIP = { 'accept-encoding': 'gzip' };
const CREATED = {
  status: 200,
  body: { id: 'dpl_1', readyState: 'READY', aliasAssigned: true },
};
const NOT_JSON = '<html></html>';

// The names have characters that take more than one byte, so the decoded
// length differs from the length of the JSON string.
const UPLOADED_SHA = '0'.repeat(40);
function project(fileCount = 400): FilesMap {
  const files: FilesMap = new Map();
  for (let i = 0; i < fileCount; i++) {
    const data = Buffer.from(`export default ${i}`);
    files.set(i.toString(16).padStart(40, '0'), {
      names: [`/project/src/módulo-${i}.js`],
      data,
      mode: 0o100644,
      size: data.byteLength,
    });
  }
  return files;
}
const MISSING_FILES = {
  status: 400,
  headers: ACCEPTS_GZIP,
  body: { error: { code: 'missing_files', missing: [UPLOADED_SHA] } },
};

describe('gzip request bodies of deployment creation', () => {
  let server: Server | undefined;
  let creations: Received[];
  let uploads: Received[];

  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>(resolve =>
      server ? server.close(() => resolve()) : resolve()
    );
    server = undefined;
  });

  /** Starts an API that answers each creation request with `replies`, in order. */
  async function api(...replies: Reply[]): Promise<VercelClientOptions> {
    creations = [];
    uploads = [];
    server = createServer(async (req, res) => {
      const chunks: Uint8Array[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const received = {
        url: req.url ?? '',
        headers: req.headers,
        bytes: body.byteLength,
        text:
          req.headers['content-encoding'] === 'gzip'
            ? gunzipSync(new Uint8Array(body)).toString()
            : body.toString(),
      };
      let reply: Reply = { status: 200, body: {} };
      if (received.url.startsWith('/v13/deployments')) {
        reply = replies[creations.length] ?? CREATED;
        creations.push(received);
      } else {
        uploads.push(received);
      }
      if (reply === 'reset') {
        res.destroy();
        return;
      }
      res.writeHead(reply.status, {
        'content-type': 'application/json',
        ...reply.headers,
      });
      res.end(
        typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)
      );
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Missing local server address');
    }
    return {
      token: 't',
      path: '/project',
      isDirectory: true,
      manual: true,
      apiUrl: `http://127.0.0.1:${address.port}`,
    };
  }

  async function collect(events: AsyncIterable<{ type: string }>) {
    const types: string[] = [];
    for await (const event of events) types.push(event.type);
    return types;
  }

  /** Runs `count` creation requests of one deployment. */
  async function createTimes(
    count: number,
    clientOptions: VercelClientOptions,
    deploymentOptions: DeploymentOptions = {}
  ) {
    const gzipRequestBodies = new GzipRequestBodies();
    const types: string[] = [];
    for (let i = 0; i < count; i++) {
      types.push(
        ...(await collect(
          deploy(
            project(),
            clientOptions,
            { name: 'app', ...deploymentOptions },
            gzipRequestBodies
          )
        ))
      );
    }
    return types;
  }

  const isGzip = (request: Received) =>
    request.headers['content-encoding'] === 'gzip';

  it('does not compress the first creation request', async () => {
    const clientOptions = await api({ ...CREATED, headers: ACCEPTS_GZIP });

    await collect(deploy(project(), clientOptions, { name: 'app' }));

    expect(creations).toHaveLength(1);
    expect(creations[0].headers['content-encoding']).toBeUndefined();
    expect(creations[0].headers['x-vercel-decoded-length']).toBeUndefined();
  });

  it('compresses a creation request after the API accepted gzip', async () => {
    const clientOptions = await api({ ...CREATED, headers: ACCEPTS_GZIP });
    const gzipRequestBodies = new GzipRequestBodies();

    for (let i = 0; i < 2; i++) {
      await collect(
        deploy(project(), clientOptions, { name: 'app' }, gzipRequestBodies)
      );
    }

    const [plain, compressed] = creations;
    const decodedBytes = Buffer.byteLength(compressed.text);
    expect(isGzip(compressed)).toBe(true);
    expect(compressed.text).toBe(plain.text);
    expect(compressed.headers['x-vercel-decoded-length']).toBe(
      String(decodedBytes)
    );
    expect(decodedBytes).toBeGreaterThan(compressed.text.length);
    expect(compressed.headers['content-length']).toBe(String(compressed.bytes));
    expect(compressed.bytes).toBeLessThan(plain.bytes / 2);
  });

  it.each([
    ['does not say that it accepts gzip', undefined],
    ['accepts another encoding only', { 'accept-encoding': 'zstd' }],
    ['refuses gzip', { 'accept-encoding': 'gzip;q=0, zstd' }],
  ])('does not compress when the API %s', async (_label, headers) => {
    const clientOptions = await api({ ...CREATED, headers });
    const gzipRequestBodies = new GzipRequestBodies();

    for (let i = 0; i < 2; i++) {
      await collect(
        deploy(project(), clientOptions, { name: 'app' }, gzipRequestBodies)
      );
    }

    expect(creations.map(isGzip)).toEqual([false, false]);
  });

  it('does not compress a small body', async () => {
    const clientOptions = await api({ ...CREATED, headers: ACCEPTS_GZIP });
    const gzipRequestBodies = new GzipRequestBodies();

    for (let i = 0; i < 2; i++) {
      await collect(
        deploy(project(3), clientOptions, { name: 'app' }, gzipRequestBodies)
      );
    }

    expect(creations.map(isGzip)).toEqual([false, false]);
  });

  it.each<[string, DeploymentOptions, boolean]>([
    ['with `env` values', { env: { TOKEN: 'secret' } }, false],
    ['with `build.env` values', { build: { env: { TOKEN: 'secret' } } }, false],
    ['with empty `env` and `build.env`', { env: {}, build: { env: {} } }, true],
  ])('sends a body %s with gzip: %s', async (_label, deploymentOptions, gzip) => {
    const clientOptions = await api({ ...CREATED, headers: ACCEPTS_GZIP });

    await createTimes(2, clientOptions, deploymentOptions);

    expect(creations.map(isGzip)).toEqual([false, gzip]);
  });

  it.each<[string, Reply]>([
    ['a 415', { status: 415, body: { error: { code: 'unsupported' } } }],
    ['a 415 that is not JSON', { status: 415, body: NOT_JSON }],
    [
      'a 400 from an API that does not decode gzip',
      { status: 400, body: { error: { code: 'bad_request' } } },
    ],
    [
      'a 400 from an API that accepts gzip',
      {
        status: 400,
        headers: ACCEPTS_GZIP,
        body: { error: { code: 'bad_request' } },
      },
    ],
    [
      'a 400 for the encoding',
      {
        status: 400,
        headers: ACCEPTS_GZIP,
        body: { error: { code: 'invalid_request_encoding' } },
      },
    ],
    ['a 400 that is not JSON', { status: 400, body: NOT_JSON }],
  ])('sends the request again without compression after %s', async (_label, refusal) => {
    const accepted = { ...CREATED, headers: ACCEPTS_GZIP };
    const clientOptions = await api(accepted, refusal, accepted, accepted);

    const types = await createTimes(3, clientOptions);

    // The request after the refusal stays uncompressed too.
    expect(creations.map(isGzip)).toEqual([false, true, false, false]);
    expect(creations[2].text).toBe(creations[0].text);
    expect(types).toEqual(['created', 'created', 'created']);
  });

  // These answers show that the API read the body, or it can have created
  // the deployment.
  it.each<[string, Reply]>([
    ['a 400 for missing files', MISSING_FILES],
    ['a 413', { status: 413, body: { error: { code: 'entity_too_large' } } }],
    ['a 500', { status: 500, body: { error: { code: 'internal_error' } } }],
    ['a 502 that is not JSON', { status: 502, body: NOT_JSON }],
    ['a connection reset', 'reset'],
  ])('does not send the request again after %s', async (_label, failure) => {
    const clientOptions = await api(
      { ...CREATED, headers: ACCEPTS_GZIP },
      failure
    );

    const types = await createTimes(2, clientOptions);

    expect(creations.map(isGzip)).toEqual([false, true]);
    expect(types).toEqual(['created', 'error']);
  });

  it('sends a gzip body again as it is for a new DPoP proof', async () => {
    const clientOptions = await api(
      { ...CREATED, headers: ACCEPTS_GZIP },
      {
        status: 401,
        headers: {
          'www-authenticate': 'DPoP error="use_dpop_nonce"',
          'dpop-nonce': 'n1',
        },
        body: { error: { code: 'unauthorized' } },
      }
    );
    const getAuthHeaders = Object.assign(
      () => ({ authorization: 'DPoP t', dpop: 'proof' }),
      { onResponse: () => {} }
    );

    const types = await createTimes(2, { ...clientOptions, getAuthHeaders });

    expect(creations.map(isGzip)).toEqual([false, true, true]);
    expect(creations[2].text).toBe(creations[0].text);
    expect(types).toEqual(['created', 'created']);
  });

  it('reports a response that is not JSON', async () => {
    const clientOptions = await api({ status: 200, body: NOT_JSON });

    const events: Array<{ type: string; payload: any }> = [];
    for await (const event of deploy(project(), clientOptions, {
      name: 'app',
    })) {
      events.push(event);
    }

    expect(creations).toHaveLength(1);
    expect(events.map(event => [event.type, event.payload.message])).toEqual([
      ['error', 'Invalid JSON response'],
    ]);
  });

  it('compresses the request that sends file references after inline files failed', async () => {
    const clientOptions = await api({
      status: 400,
      headers: ACCEPTS_GZIP,
      body: { error: { code: 'file_upload_failed' } },
    });

    const types = await collect(
      deploy(
        project(),
        { ...clientOptions, firstDeployment: true },
        { name: 'app' }
      )
    );

    const sentInline = (request: Received) =>
      JSON.parse(request.text).files.some((file: object) => 'data' in file);
    expect(creations.map(sentInline)).toEqual([true, false]);
    expect(creations.map(isGzip)).toEqual([false, true]);
    expect(types).toEqual(['created']);
  });

  it('compresses the creation request that follows the file upload', async () => {
    const clientOptions = await api(
      MISSING_FILES,
      CREATED,
      MISSING_FILES,
      CREATED
    );

    // Two deployments. The second one starts uncompressed again.
    const types: string[] = [];
    for (let i = 0; i < 2; i++) {
      types.push(
        ...(await collect(upload(project(), clientOptions, { name: 'app' })))
      );
    }

    expect(uploads).toHaveLength(2);
    expect(uploads[0].headers['content-encoding']).toBeUndefined();
    expect(creations.map(isGzip)).toEqual([false, true, false, true]);
    expect(creations[1].text).toBe(creations[0].text);
    expect(types.filter(type => type === 'created')).toHaveLength(2);
    expect(types).not.toContain('error');
  });

  it('uploads the files once when the API refuses the gzip body', async () => {
    const clientOptions = await api(MISSING_FILES, {
      status: 415,
      body: { error: { code: 'unsupported_request_encoding' } },
    });

    const types = await collect(
      upload(project(), clientOptions, { name: 'app' })
    );

    expect(uploads).toHaveLength(1);
    expect(creations.map(isGzip)).toEqual([false, true, false]);
    expect(creations[2].text).toBe(creations[0].text);
    expect(types).toContain('created');
    expect(types).not.toContain('error');
  });
});
