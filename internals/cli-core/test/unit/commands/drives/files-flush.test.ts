import { describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import {
  REVISION,
  fsError,
  jsonError,
  run,
  stderr,
  stdout,
  useDriveFsSetup,
  useFlush,
} from './fs-fixture';

describe('drives files flush', () => {
  useDriveFsSetup();

  it('returns the revision as JSON', async () => {
    const flushes = useFlush();

    expect(await run('files', 'flush', 'cache', '--json')).toBe(0);
    expect(flushes).toEqual([
      { teamId: 'team_dummy', projectId: 'prj_drives' },
    ]);
    expect(JSON.parse(stdout())).toEqual({
      flush: { drive: 'cache', revision: REVISION },
      outcome: 'flushed',
    });
  });

  it('writes the revision to a redirected stdout', async () => {
    client.stdout.isTTY = false;
    useFlush();

    expect(await run('files', 'flush', 'cache')).toBe(0);
    expect(stdout()).toBe(`${REVISION}\n`);
    expect(stderr()).toMatch(/Flushed\s+drive cache/);
    expect(stderr()).toMatch(new RegExp(`Revision\\s+${REVISION}`));
  });

  it('says when a drive has no revision', async () => {
    client.stdout.isTTY = false;
    useFlush(null);

    expect(await run('files', 'flush', 'cache')).toBe(0);
    expect(stdout()).toBe('');
    expect(stderr()).toContain('The drive has no changes yet');
  });

  it.each([
    [[]],
    [['cache', '/a']],
    [['ca che']],
  ])('rejects %j before any request', async args => {
    const fetch = vi.spyOn(client, 'fetch');

    expect(await run('files', 'flush', ...args, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError().reason).toBe('invalid_arguments');
  });

  it('reports a busy drive', async () => {
    client.scenario.post('/v1/drives/:name/fs/flush', (_req, res) => {
      const { status, body } = fsError(409, 'drive_busy');
      res.status(status).json(body);
    });

    expect(await run('files', 'flush', 'cache', '--json')).toBe(1);
    const error = jsonError();
    expect(error.reason).toBe('conflict');
    expect(error.message).toContain("Can't flush drive cache.");
    expect(error.data.remoteMessage).toBe('server-secret');
  });

  it('reports a failed flush as an error that is safe to repeat', async () => {
    client.scenario.post('/v1/drives/:name/fs/flush', (_req, res) => {
      const { status, body } = fsError(500, 'internal_error');
      res.status(status).json(body);
    });

    expect(await run('files', 'flush', 'cache', '--json')).toBe(1);
    expect(jsonError()).toMatchObject({
      reason: 'api_error',
      message: 'Failed to flush drive cache in app.',
    });
  });

  it('reports a missing drive', async () => {
    client.scenario.post('/v1/drives/:name/fs/flush', (_req, res) => {
      const { status, body } = fsError(404, 'not_found');
      res.status(status).json(body);
    });

    expect(await run('files', 'flush', 'cache', '--json')).toBe(1);
    expect(jsonError().reason).toBe('not_found');
  });

  it('writes the revision to stdout in a non-interactive run on a terminal', async () => {
    client.nonInteractive = true;
    useFlush();

    expect(await run('files', 'flush', 'cache')).toBe(0);
    expect(stdout()).toBe(`${REVISION}\n`);
  });
});
