import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { deploy } from '../src/deploy';
import { GzipRequestBodies } from '../src/utils/gzip-request-body';
import type { FilesMap } from '../src/utils/hashes';
import type { CreationRequest, VercelClientOptions } from '../src/types';

const CREATED = { id: 'dpl_1', readyState: 'READY', aliasAssigned: true };

function project(): FilesMap {
  const files: FilesMap = new Map();
  for (let i = 0; i < 400; i++) {
    files.set(i.toString(16).padStart(40, '0'), {
      names: [`/project/src/file-${i}.js`],
      mode: 0o100644,
      size: 10,
    });
  }
  return files;
}

describe('onCreationRequest', () => {
  let server: Server | undefined;
  // What happened, in order: a callback call or a request that arrived.
  let order: string[];

  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>(resolve =>
      server ? server.close(() => resolve()) : resolve()
    );
    server = undefined;
  });

  /**
   * Starts an API that says that it accepts gzip, and answers the creation
   * requests with `statuses`, in order.
   */
  async function api(
    ...statuses: Array<number | 'reset'>
  ): Promise<VercelClientOptions> {
    order = [];
    let count = 0;
    server = createServer((req, res) => {
      order.push('request');
      const status = statuses[count++] ?? 200;
      req.resume();
      req.on('end', () => {
        if (status === 'reset') {
          res.destroy();
          return;
        }
        res.writeHead(status, {
          'content-type': 'application/json',
          'accept-encoding': 'gzip',
        });
        res.end(
          JSON.stringify(
            status === 200 ? CREATED : { error: { code: 'forbidden' } }
          )
        );
      });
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

  /** Runs `count` creation requests of one deployment. */
  async function createTimes(
    count: number,
    clientOptions: VercelClientOptions
  ) {
    const gzipRequestBodies = new GzipRequestBodies();
    const events: Array<{ type: string; payload: any }> = [];
    for (let i = 0; i < count; i++) {
      for await (const event of deploy(
        project(),
        clientOptions,
        { name: 'app' },
        gzipRequestBodies
      )) {
        events.push(event);
      }
    }
    return events;
  }

  /** Records each ended request in `requests`. */
  function record(requests: CreationRequest[], starts: number[] = []) {
    return (decodedBytes: number) => {
      order.push('start');
      starts.push(decodedBytes);
      return (request: CreationRequest) => {
        order.push('done');
        requests.push(request);
      };
    };
  }

  it('calls the callback before the request, and its result after', async () => {
    const clientOptions = await api(200);
    const requests: CreationRequest[] = [];
    const starts: number[] = [];

    await createTimes(1, {
      ...clientOptions,
      onCreationRequest: record(requests, starts),
    });

    expect(order).toEqual(['start', 'request', 'done']);
    expect(starts).toEqual([requests[0].decodedBytes]);
    expect(requests).toEqual([
      {
        bytes: requests[0].decodedBytes,
        decodedBytes: expect.any(Number),
        gzip: false,
        status: 200,
      },
    ]);
    expect(requests[0].decodedBytes).toBeGreaterThan(16 * 1024);
  });

  it('reports a gzip request, its refusal, and the request sent again', async () => {
    const clientOptions = await api(200, 415, 200);
    const requests: CreationRequest[] = [];

    await createTimes(2, {
      ...clientOptions,
      onCreationRequest: record(requests),
    });

    const [plain, refused, again] = requests;
    expect(requests).toHaveLength(3);
    expect(refused).toEqual({
      bytes: expect.any(Number),
      decodedBytes: plain.decodedBytes,
      gzip: true,
      status: 415,
    });
    expect(refused.bytes).toBeLessThan(plain.bytes);
    expect(again).toEqual({ ...plain, status: 200 });
  });

  it('reports a request that got no response', async () => {
    const clientOptions = await api('reset');
    const requests: CreationRequest[] = [];

    const events = await createTimes(1, {
      ...clientOptions,
      onCreationRequest: record(requests),
    });

    expect(requests).toEqual([
      {
        bytes: expect.any(Number),
        decodedBytes: expect.any(Number),
        gzip: false,
        status: undefined,
      },
    ]);
    expect(events.map(event => event.type)).toEqual(['error']);
  });

  it('keeps the error of the request when the callback throws', async () => {
    const clientOptions = await api('reset');

    const events = await createTimes(1, {
      ...clientOptions,
      onCreationRequest: () => () => {
        throw new Error('callback');
      },
    });

    expect(events.map(event => event.type)).toEqual(['error']);
    expect(events[0].payload.message).not.toBe('callback');
  });

  it.each([
    [
      'before the request',
      () => {
        throw new Error('callback');
      },
    ],
    [
      'after the request',
      () => () => {
        throw new Error('callback');
      },
    ],
  ])('creates the deployment when the callback throws %s', async (_label, onCreationRequest) => {
    const clientOptions = await api(200);

    const events = await createTimes(1, {
      ...clientOptions,
      onCreationRequest,
    });

    expect(events.map(event => event.type)).toEqual(['created']);
  });
});
