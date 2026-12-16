import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Span, type TraceEvent } from '@vercel/build-utils';
import deploy from '../../../../src/commands/deploy';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const COUNT = expect.stringMatching(/^[1-9][0-9]*$/);
const CREATION = { http_method: 'POST', http_route: '/v*/deployments' };

describe('deploy creation request spans', () => {
  let spans: TraceEvent[];

  beforeEach(() => {
    // CI sets VERCEL_TELEMETRY_DISABLED, which turns off span tracing.
    vi.stubEnv('VERCEL_TELEMETRY_DISABLED', '');
    spans = [];
    client.rootSpan = new Span({
      name: 'vc.cli',
      reporter: { report: event => spans.push(event) },
    });
  });

  afterEach(() => {
    client.rootSpan = undefined;
    vi.unstubAllEnvs();
  });

  const created = (res: Response) =>
    res.json({
      creator: { uid: 'user', username: 'user' },
      id: 'dpl_request_spans',
      readyState: 'BUILDING',
      url: 'request-spans.vercel.app',
    });

  /**
   * Sets up a project whose creation body is large enough to compress. The
   * API answers the first creation request with one missing file and says
   * that it accepts gzip. `answer` answers the later creation requests.
   */
  function setup(answer: (res: Response, request: number) => void) {
    useUser();
    useTeams('team_dummy');
    useProject({ ...defaultProject, name: 'static', id: 'static' });

    client.cwd = setupUnitFixture('commands/deploy/static');
    mkdirSync(join(client.cwd, 'extra'));
    for (let i = 0; i < 300; i++) {
      writeFileSync(join(client.cwd, 'extra', `file-${i}.txt`), `file ${i}`);
    }
    const missing = createHash('sha1').update('file 0').digest('hex');

    const encodings: Array<string | undefined> = [];
    client.scenario.post('/v13/deployments', (req: Request, res: Response) => {
      encodings.push(req.headers['content-encoding']);
      if (encodings.length === 1) {
        res.setHeader('Accept-Encoding', 'gzip');
        res
          .status(400)
          .json({ error: { code: 'missing_files', missing: [missing] } });
        return;
      }
      answer(res, encodings.length);
    });
    client.scenario.post('/v2/files', (_req: Request, res: Response) => {
      res.json({});
    });
    client.setArgv('deploy', '--no-wait');
    return encodings;
  }

  /** The spans of the creation requests, in order. */
  const creationRequests = () =>
    spans.filter(
      event => event.name === 'vc.cli.api.request' && 'attempt' in event.tags
    );

  it('records the creation requests of a large body under the upload step', async () => {
    const encodings = setup(res => created(res));

    expect(await deploy(client)).toEqual(0);
    expect(encodings).toEqual([undefined, 'gzip']);

    const upload = spans.find(event => event.name === 'vc.cli.deploy.upload');
    const [first, second, ...rest] = creationRequests();
    expect(rest).toEqual([]);
    expect([first.parentId, second.parentId]).toEqual([upload?.id, upload?.id]);
    // The 400 for the missing file is not recorded.
    expect(first.tags).toEqual({
      ...CREATION,
      attempt: '1',
      byte_count: COUNT,
    });
    expect(second.tags).toEqual({
      ...CREATION,
      attempt: '2',
      byte_count: COUNT,
      http_status_code: '200',
    });
    // The lower size shows the compressed body.
    expect(Number(second.tags.byte_count)).toBeLessThan(
      Number(first.tags.byte_count) / 2
    );
  });

  it.each([
    [415, 'unsupported_request_encoding'],
    [400, 'bad_request'],
  ])('records a gzip request that the API refuses with a %s', async (status, code) => {
    const encodings = setup((res, request) =>
      request === 2
        ? res.status(status).json({ error: { code } })
        : created(res)
    );

    expect(await deploy(client)).toEqual(0);
    expect(encodings).toEqual([undefined, 'gzip', undefined]);

    const [first, refused, again] = creationRequests();
    expect(refused.tags).toEqual({
      ...CREATION,
      attempt: '2',
      byte_count: COUNT,
      http_status_code: String(status),
    });
    expect(Number(refused.tags.byte_count)).toBeLessThan(
      Number(first.tags.byte_count) / 2
    );
    expect(again.tags).toEqual({
      ...CREATION,
      attempt: '3',
      byte_count: first.tags.byte_count,
      http_status_code: '200',
    });
  });

  it('marks a creation request that got no response', async () => {
    setup(res => res.destroy());

    expect(await deploy(client)).toEqual(1);

    const failed = creationRequests()[1];
    expect(failed.tags).toEqual({
      ...CREATION,
      attempt: '2',
      byte_count: COUNT,
      error: 'true',
    });
  });

  it('does not record the creation request of a small body', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({ ...defaultProject, name: 'static', id: 'static' });
    client.cwd = setupUnitFixture('commands/deploy/static');
    client.scenario.post('/v13/deployments', (_req: Request, res: Response) => {
      created(res);
    });
    client.setArgv('deploy', '--no-wait');

    expect(await deploy(client)).toEqual(0);

    expect(spans.some(event => event.name === 'vc.cli.deploy.upload')).toBe(
      true
    );
    expect(creationRequests()).toEqual([]);
  });
});
