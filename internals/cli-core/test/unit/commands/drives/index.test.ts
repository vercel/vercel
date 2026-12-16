import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriveMetadata } from '@vercel/drives';
import drives from '../../../../src/commands/drives';
import { client } from '../../../mocks/client';
import {
  defaultProject,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { outputJsonSync } from 'fs-extra';
import { join } from 'path';
import {
  decodeDriveListCursor,
  encodeDriveListCursor,
} from '../../../../src/util/drives/list-cursor';

function drive(
  name = 'cache',
  metadata: Partial<DriveMetadata> = {}
): DriveMetadata {
  return {
    id: `drv_${name}`,
    name,
    projectId: 'prj_drives',
    region: 'iad1',
    maxSizeBytes: 1024 ** 4,
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 30_000,
    ...metadata,
  };
}

const stdout = () => client.stdout.getFullOutput();
const stderr = () => client.stderr.getFullOutput();

function run(...args: string[]) {
  client.setArgv('drives', ...args, '--project', 'app');
  return drives(client);
}

function linkProject(projectId = 'prj_drives') {
  outputJsonSync(join(client.cwd, '.vercel/project.json'), {
    orgId: 'team_dummy',
    projectId,
  });
}

function jsonError() {
  expect(stdout()).toBe('');
  expect(stderr().trim().split('\n')).toHaveLength(1);
  expect(stderr()).not.toContain('\u001b');
  return JSON.parse(stderr());
}

function useDrive(metadata = drive(), status = 200) {
  client.scenario.get(
    `/v1/drives/${encodeURIComponent(metadata.name)}`,
    (req, res) => {
      expect(req.query).toMatchObject({
        projectId: 'prj_drives',
        teamId: 'team_dummy',
      });
      res.status(status).json({ drive: metadata });
    }
  );
}

function useDelete(statusById: Record<string, number> = {}) {
  const deleted: string[] = [];
  client.scenario.delete('/v1/drives/:id', (req, res) => {
    deleted.push(req.params.id);
    expect(req.query).toMatchObject({
      projectId: 'prj_drives',
      teamId: 'team_dummy',
    });
    const status = statusById[req.params.id] ?? 200;
    res.status(status).json(
      status < 300
        ? { drive: drive() }
        : {
            error: {
              code: 'drive_error',
              message: 'server-secret\u001b[31m',
            },
          }
    );
  });
  return deleted;
}

describe('drives', () => {
  beforeEach(() => {
    client.reset();
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    useUser();
    for (const variable of [
      'VERCEL_ORG_ID',
      'VERCEL_PROJECT_ID',
      'NOW_ORG_ID',
      'NOW_PROJECT_ID',
    ]) {
      vi.stubEnv(variable, undefined);
    }
    useTeams('team_dummy', { failNoAccess: true, apiVersion: 1 });
    useProject({
      ...defaultProject,
      id: 'prj_drives',
      name: 'app',
      accountId: 'team_dummy',
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    ['list', '--unknown'],
    ['list', 'extra'],
    ['list', '--limit', '0'],
    ['list', '--limit', '1.5'],
    ['list', '--sort-order', 'up'],
    ['get-or-create'],
    ['get-or-create', ''],
    ...[
      'cache.v1',
      'a'.repeat(65),
      'cache/path',
      'cache name',
      ' café',
      ' cache',
      'cache ',
      'cache\n',
    ].map(name => ['get-or-create', name]),
    ['get-or-create', 'cache', 'extra'],
    ['get-or-create', 'cache', '--max-size', '2TibB'],
    ['get-or-create', 'cache', '--max-size', '0'],
    ['get-or-create', 'cache', '--max-size', '-1'],
    ['get-or-create', 'cache', '--max-size', '9007199254740992'],
    ['get-or-create', 'cache', '--region', ' '],
    ['fork', 'parent'],
    ['fork', 'cache', 'cache.v1'],
    ['fork', 'cache', 'a'.repeat(65)],
    ['fork', 'cache', ' cache'],
    ['fork', 'cache', 'cache '],
    ['fork', 'cache', 'cache\n'],
    ['fork', 'cache', 'café'],
    ['fork', 'cache', 'cache'],
    ['fork', 'legacy.name', 'copy'],
    ['fork', ' cache', 'copy'],
    ['get-or-create', 'cache', '--max-size', '1024'],
    ['get-or-create', 'cache', '--max-size', '1.5MiB'],
    ['get-or-create', 'cache', '--max-size', '1073745921'],
    ['delete'],
    ['delete', 'cache\nspoof'],
    ['delete', 'cache', '--yes'],
  ])('rejects invalid input before requests: %j', async (...args) => {
    const fetch = vi.spyOn(client, 'fetch');
    expect(await run(...args, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError().reason).toBe('invalid_arguments');
  });

  it('rejects an unknown command without requests', async () => {
    const fetch = vi.spyOn(client, 'fetch');
    expect(await run('unknown', '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    const error = jsonError();
    expect(error.reason).toBe('unknown_command');
    expect(error.message).toBe('Unknown command unknown for vercel drives.');
    expect(error.next).toEqual([
      expect.objectContaining({
        command: 'vercel drives --help',
        when: 'See all commands',
      }),
    ]);
  });

  it.each([
    { status: 403, reason: 'permission_denied' },
    { status: 404, reason: 'not_found' },
  ])('does not suggest listing again on HTTP $status', async ({
    status,
    reason,
  }) => {
    client.scenario.get('/v1/drives', (_req, res) => {
      res.status(status).json({ error: { code: 'error', message: 'Denied' } });
    });

    expect(await run('list', '--json')).toBe(1);
    const error = jsonError();
    expect(error.reason).toBe(reason);
    expect(error.next).toEqual([]);
  });

  it('reports a denied get-or-create request', async () => {
    client.scenario.post('/v1/drives/cache', (_req, res) => {
      res.status(403).json({ error: { code: 'forbidden', message: 'Denied' } });
    });

    expect(await run('get-or-create', 'cache', '--json')).toBe(1);
    expect(jsonError().reason).toBe('permission_denied');
  });

  it('reports a denied fork request', async () => {
    useDrive();
    client.scenario.post('/v1/drives/cache/fork', (_req, res) => {
      res.status(403).json({ error: { code: 'forbidden', message: 'Denied' } });
    });

    expect(await run('fork', 'cache', 'copy', '--json')).toBe(1);
    expect(jsonError().reason).toBe('permission_denied');
  });

  it.each(['list', 'ls'])('lists drives as JSON with %s', async action => {
    const item = drive();
    const queries: unknown[] = [];
    client.scenario.get('/v1/drives', (req, res) => {
      queries.push(req.query);
      res.json({ drives: [item], pagination: { count: 1, next: 'next-page' } });
    });
    expect(
      await run(
        action,
        '--json',
        '--name-prefix',
        'cache',
        '--sort-order',
        'asc',
        '-n',
        '10',
        '--next',
        encodeDriveListCursor({
          cursor: 'previous',
          projectId: 'prj_drives',
          teamId: 'team_dummy',
          namePrefix: 'cache',
          sortOrder: 'asc',
        })
      )
    ).toBe(0);
    expect(queries).toEqual([
      {
        teamId: 'team_dummy',
        projectId: 'prj_drives',
        limit: '10',
        cursor: 'previous',
        namePrefix: 'cache',
        sortBy: 'name',
        sortOrder: 'asc',
      },
    ]);
    expect(JSON.parse(stdout())).toEqual({
      drives: [item],
      pagination: { next: expect.any(String) },
    });
    expect(
      decodeDriveListCursor(JSON.parse(stdout()).pagination.next)
    ).toMatchObject({
      cursor: 'next-page',
      namePrefix: 'cache',
      sortOrder: 'asc',
    });
    expect(stderr()).toBe('');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:list', value: action },
      { key: 'option:project', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
      { key: 'option:limit', value: '[REDACTED]' },
      { key: 'option:next', value: '[REDACTED]' },
      { key: 'option:name-prefix', value: '[REDACTED]' },
      { key: 'option:sort-order', value: '[REDACTED]' },
    ]);
  });

  it('routes flags before the subcommand', async () => {
    client.scenario.get('/v1/drives', (req, res) => {
      res.json({ drives: [], pagination: { count: 0, next: null } });
    });
    client.setArgv('drives', '--project=app', '--json', 'ls');
    expect(await drives(client)).toBe(0);
    expect(JSON.parse(stdout()).drives).toEqual([]);
    expect(stderr()).toBe('');
  });

  it('prints the table to stdout and preserves filters in the next command', async () => {
    client.scenario.get('/v1/drives', (req, res) => {
      res.json({
        drives: [drive()],
        pagination: { count: 1, next: 'next-page' },
      });
    });
    expect(
      await run(
        'list',
        '--name-prefix',
        'cache',
        '--sort-order',
        'asc',
        '--token',
        'secret-token'
      )
    ).toBe(0);
    expect(stdout()).toContain('cache');
    expect(stdout()).toContain('Attached Sandbox');
    expect(stderr()).toMatch(/\n\n\s*Next page:/);
    expect(stderr()).toMatch(/vercel drives list --next \S+/);
    expect(stderr()).not.toContain('--name-prefix');
    expect(stderr()).not.toContain('secret-token');
  });

  it('names the project and a create command when it has no drives', async () => {
    client.scenario.get('/v1/drives', (req, res) => {
      expect(req.query.limit).toBe('50');
      res.json({ drives: [], pagination: { count: 0, next: null } });
    });
    expect(await run('list')).toBe(0);
    expect(stdout()).toBe('');
    expect(stderr()).toContain('  No drives in app.\n');
    expect(stderr()).toContain(
      '\n  Create one:\n    vercel drives get-or-create'
    );
    expect(stderr()).not.toContain('No drives found.');
    expect(stderr()).not.toContain('Run vercel drives --help');
    expect(stderr()).not.toContain('Next page:');
  });

  it.each([
    'explicit project',
    'explicit scope',
  ])('creates in the listed project from %s context', async source => {
    linkProject('prj_other');
    client.scenario.get('/v1/drives', (req, res) => {
      expect(req.query.projectId).toBe('prj_drives');
      res.json({ drives: [], pagination: { count: 0, next: null } });
    });
    const createdIn: string[] = [];
    client.scenario.post('/v1/drives/cache', (req, res) => {
      createdIn.push(req.body.projectId);
      expect(req.query.teamId).toBe('team_dummy');
      res.json({
        drive: drive(),
      });
    });
    client.setArgv(
      'drives',
      'list',
      '--project',
      'app',
      ...(source === 'explicit scope' ? ['--scope', 'team_dummy'] : []),
      '--token',
      'secret-token'
    );

    expect(await drives(client)).toBe(0);
    const hint = client.stderr
      .getFullOutput()
      .match(/Create one:\n {4}(.+)\n/)?.[1];
    expect(hint).toContain('--project prj_drives');
    expect(hint).toContain('--scope team_dummy');
    expect(hint).not.toContain('secret-token');
    expect(hint?.match(/--scope/g)).toHaveLength(1);

    const argv = hint!.replace("'<NAME>'", 'cache').split(' ').slice(1);
    client.setArgv(...argv, '--json');
    expect(await drives(client)).toBe(0);
    expect(createdIn).toEqual(['prj_drives']);
  });

  it('points to the filter when no drives match it', async () => {
    client.scenario.get('/v1/drives', (req, res) => {
      res.json({ drives: [], pagination: { count: 0, next: null } });
    });
    expect(await run('list', '--name-prefix', 'missing')).toBe(0);
    expect(stdout()).toBe('');
    expect(stderr()).toContain(
      '  No drives match this filter. Remove --name-prefix to see all drives.\n'
    );
    expect(stderr()).not.toContain('No drives in');
    expect(stderr()).not.toContain('Create one');
  });

  it('caps the list limit at the API maximum and reports the warning in JSON', async () => {
    client.scenario.get('/v1/drives', (req, res) => {
      expect(req.query.limit).toBe('50');
      res.json({ drives: [], pagination: { count: 0, next: null } });
    });
    expect(await run('list', '--limit', '75', '--json')).toBe(0);
    expect(JSON.parse(stdout()).warnings).toEqual([
      {
        reason: 'limit_clamped',
        message: 'The maximum limit is 50. Using --limit 50.',
      },
    ]);
    expect(stderr()).toBe('');
  });

  it.each([
    ['50', '50', false],
    ['51', '50', true],
  ])('sends --limit %s as %s and warns=%s on stderr', async (requested, sent, warns) => {
    client.scenario.get('/v1/drives', (req, res) => {
      expect(req.query.limit).toBe(sent);
      res.json({ drives: [], pagination: { count: 0, next: null } });
    });
    expect(await run('list', '--limit', requested)).toBe(0);
    const warning = 'The maximum limit is 50. Using --limit 50.';
    if (warns) expect(stderr()).toContain(warning);
    else expect(stderr()).not.toContain(warning);
  });

  it('keeps the drive filter out of debug logs', async () => {
    client.scenario.get('/v1/drives', (req, res) => {
      res.json({ drives: [], pagination: { count: 0, next: null } });
    });
    const fetch = vi.spyOn(client, 'fetch');
    expect(await run('list', '--name-prefix', 'secret-prefix')).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/v1/drives?'),
      expect.objectContaining({ redactQuery: true })
    );
  });

  it('requires an existing project without linking or creating one', async () => {
    client.setArgv('drives', 'list', '--json');
    const input = vi.spyOn(client.input, 'text');
    expect(await drives(client)).toBe(1);
    expect(jsonError().reason).toBe('not_linked');
    expect(input).not.toHaveBeenCalled();
  });

  it('does not fall back to a linked project when the explicit project is missing', async () => {
    linkProject();
    useUnknownProject();
    client.setArgv(
      'drives',
      'get-or-create',
      'cache',
      '--project',
      'typo',
      '--json'
    );
    const requests: unknown[] = [];
    client.scenario.post('/v1/drives/cache', (req, res) => {
      requests.push(req.body);
      res.json({ drive: drive() });
    });
    expect(await drives(client)).toBe(1);
    expect(requests).toEqual([]);
    expect(jsonError().reason).toBe('project_not_found');
  });

  it('uses an explicit project in place of the linked project', async () => {
    linkProject('prj_other');
    client.scenario.get('/v1/drives', (req, res) => {
      expect(req.query.projectId).toBe('prj_drives');
      res.json({ drives: [], pagination: { count: 0, next: null } });
    });
    expect(await run('list', '--json')).toBe(0);
    expect(stderr()).toBe('');
  });

  it('removes terminal controls from remote table values', async () => {
    client.scenario.get('/v1/drives', (req, res) => {
      res.json({
        drives: [
          drive('cache\u001b[31m\nspoof', {
            currentSandboxName: 'sbx\u202Ehidden',
          }),
        ],
        pagination: { count: 1, next: null },
      });
    });
    expect(await run('list')).toBe(0);
    expect(stdout()).toContain('cache\\nspoof');
    expect(stdout()).toContain('sbxhidden');
    expect(stdout()).not.toContain('\u001b');
    expect(stdout()).not.toContain('\u202E');
  });

  it.each([
    'a',
    'A0_-'.repeat(16),
  ])('creates a drive with a valid boundary name: %s', async name => {
    client.scenario.post('/v1/drives/:name', (req, res) => {
      expect(req.body).toEqual({ projectId: 'prj_drives' });
      res.json({ drive: drive(req.params.name) });
    });

    expect(await run('get-or-create', name, '--json')).toBe(0);
    expect(JSON.parse(stdout()).drive.name).toBe(name);
    expect(stderr()).toBe('');
  });

  it.each([
    ['200GiB', 200 * 1024 ** 3],
    ['2TiB', 2 * 1024 ** 4],
    ['5 GB', 5 * 1024 ** 3],
    ['1.5GiB', 1.5 * 1024 ** 3],
    ['1073741824', 1024 ** 3],
  ])('creates a drive with binary size %s', async (size, expected) => {
    const requests: unknown[] = [];
    client.scenario.post('/v1/drives/cache', (req, res) => {
      requests.push({ body: req.body, query: req.query });
      res.json({ drive: drive('cache', { maxSizeBytes: expected }) });
    });
    expect(
      await run(
        'get-or-create',
        'cache',
        '--max-size',
        size,
        '--region',
        'iad1',
        '--json'
      )
    ).toBe(0);
    expect(requests).toEqual([
      {
        body: {
          projectId: 'prj_drives',
          maxSizeBytes: expected,
          region: 'iad1',
        },
        query: { teamId: 'team_dummy' },
      },
    ]);
    expect(JSON.parse(stdout())).toMatchObject({
      outcome: 'ready',
      drive: { name: 'cache', maxSizeBytes: expected },
    });
    expect(stderr()).toBe('');
  });

  it('leaves default size and region to the API and prints a size hint', async () => {
    client.scenario.post('/v1/drives/cache', (req, res) => {
      expect(req.body).toEqual({ projectId: 'prj_drives' });
      res.json({ drive: drive() });
    });
    expect(await run('get-or-create', 'cache')).toBe(0);
    expect(stdout()).toBe('');
    expect(stderr()).toContain('Ready');
    expect(stderr()).toContain('Max size');
    expect(stderr()).toMatch(/Project\s+app/);
    expect(stderr()).toContain('Set --max-size at creation.');
  });

  it.each([
    true,
    false,
  ])('forks the exact parent drive with JSON=%s', async json => {
    useDrive();
    client.scenario.post('/v1/drives/cache/fork', (req, res) => {
      expect(req.body).toEqual({ name: 'copy' });
      expect(req.query).toMatchObject({
        projectId: 'prj_drives',
        teamId: 'team_dummy',
      });
      res.json({ drive: drive('copy', { parentDriveId: 'drv_cache' }) });
    });
    expect(
      await run('fork', 'cache', 'copy', ...(json ? ['--json'] : []))
    ).toBe(0);
    if (json) {
      expect(JSON.parse(stdout())).toMatchObject({
        outcome: 'forked',
        drive: { name: 'copy', parentDriveId: 'drv_cache' },
      });
      expect(stderr()).toBe('');
    } else {
      expect(stdout()).toBe('');
      expect(stderr()).toMatch(/Project\s+app/);
      expect(stderr()).toContain('Forked from');
    }
  });

  it('does not fork when the parent is missing', async () => {
    useDrive(drive(), 404);
    const mutation = vi.fn();
    client.scenario.post('/v1/drives/cache/fork', mutation);
    expect(await run('fork', 'cache', 'copy', '--json')).toBe(1);
    expect(mutation).not.toHaveBeenCalled();
    expect(jsonError()).toMatchObject({
      reason: 'not_found',
      message: "Couldn't find drive cache in app.",
    });
  });

  it('keeps a drive ID as the parent and accepts a 64-character destination', async () => {
    const parent = 'drv_cache';
    const name = 'A0_-'.repeat(16);
    useDrive(drive(parent));
    const requests: unknown[] = [];
    client.scenario.post(`/v1/drives/${parent}/fork`, (req, res) => {
      requests.push(req.body);
      res.json({ drive: drive(name) });
    });

    expect(await run('fork', parent, name, '--json')).toBe(0);
    expect(requests).toEqual([{ name }]);
    expect(JSON.parse(stdout()).drive.name).toBe(name);
    expect(stderr()).toBe('');
  });

  it('does not repeat a fork after an unknown outcome', async () => {
    useDrive();
    const attempts: unknown[] = [];
    client.scenario.post('/v1/drives/cache/fork', (req, res) => {
      attempts.push(req.body);
      res
        .status(503)
        .json({ error: { code: 'unavailable', message: 'server-secret' } });
    });
    expect(await run('fork', 'cache', 'copy', '--json')).toBe(1);
    expect(attempts).toHaveLength(1);
    expect(jsonError()).toMatchObject({
      reason: 'unknown_outcome',
      data: { remote: 'unknown' },
    });
    expect(stderr()).not.toContain('server-secret');
  });

  it.each([
    true,
    false,
  ])('writes the drive name only to piped stdout (TTY=%s)', async isTTY => {
    client.stdout.isTTY = isTTY;
    client.nonInteractive = true;
    client.scenario.post('/v1/drives/cache', (_req, res) => {
      res.json({ drive: drive() });
    });
    expect(await run('get-or-create', 'cache')).toBe(0);
    expect(stdout()).toBe(isTTY ? '' : 'cache\n');
  });

  it.each([
    {
      status: 402,
      reason: 'payment_required',
      remote: 'Hobby teams can use up to 15 GiB of Drive storage.',
    },
    {
      status: 400,
      reason: 'invalid_request',
      remote: 'The maxSizeBytes value must not exceed the Drive quota.',
    },
  ])('shows the API cause of a $status from get-or-create', async ({
    status,
    reason,
    remote,
  }) => {
    client.scenario.post('/v1/drives/cache', (_req, res) => {
      res
        .status(status)
        .json({ error: { code: reason, message: `${remote}\u001b[31m` } });
    });

    expect(await run('get-or-create', 'cache')).toBe(1);
    expect(stderr()).toContain(`Vercel API: ${remote}`);
    expect(stderr()).not.toContain('Check your connection');
    expect(stderr()).not.toContain('\u001b');
  });

  it.each([
    {
      status: 402,
      reason: 'payment_required',
      next: [
        {
          when: 'Find drives to delete',
          command: 'vercel drives list --project app',
        },
      ],
    },
    {
      status: 400,
      reason: 'invalid_request',
      next: [],
    },
  ])('keeps the API cause of a $status in JSON data', async ({
    status,
    reason,
    next,
  }) => {
    const remote = 'The Drives API refused the request.';
    client.scenario.post('/v1/drives/cache', (_req, res) => {
      res.status(status).json({ error: { code: reason, message: remote } });
    });
    expect(await run('get-or-create', 'cache', '--json')).toBe(1);
    const error = jsonError();
    expect(error.reason).toBe(reason);
    expect(error.message).not.toContain(remote);
    expect(error.data.remoteMessage).toBe(remote);
    expect(error.next).toEqual(next.map(step => expect.objectContaining(step)));
  });

  it('keeps the drive name out of debug logs', async () => {
    client.scenario.post('/v1/drives/cache', (_req, res) => {
      res.json({ drive: drive() });
    });
    const fetch = vi.spyOn(client, 'fetch');
    expect(await run('get-or-create', 'cache', '--json')).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      '/v1/drives/cache',
      expect.objectContaining({ redactUrl: true })
    );
  });

  it('keeps the scope out of a usage error help step', async () => {
    client.setArgv(
      'drives',
      'get-or-create',
      'bad.name',
      '--scope',
      'me@example.com',
      '--json'
    );
    expect(await drives(client)).toBe(2);
    expect(stderr()).not.toContain('me@example.com');
    expect(jsonError().next).toEqual([
      expect.objectContaining({ command: 'vercel drives --help' }),
    ]);
  });

  it('keeps the scope out of help steps', async () => {
    client.setArgv('drives', 'unknown', '--scope', 'me@example.com', '--json');
    expect(await drives(client)).toBe(2);
    expect(stderr()).not.toContain('me@example.com');
    expect(jsonError().next).toEqual([
      expect.objectContaining({ command: 'vercel drives --help' }),
    ]);
  });

  it('names the team instead of an email scope in next steps', async () => {
    client.setArgv('drives', 'list', '--scope', 'me@example.com', '--json');
    expect(await drives(client)).toBe(1);
    expect(stderr()).not.toContain('me@example.com');
    const error = jsonError();
    expect(error.reason).toBe('not_linked');
    expect(error.next).toEqual([
      expect.objectContaining({
        command: "vercel drives list --project '<PROJECT>' --scope team_dummy",
      }),
    ]);
  });

  it.each([
    {
      status: 409,
      code: 'conflict',
      remote: 'Drive "copy" already exists.',
      reason: 'conflict',
      headline: 'Drive copy already exists.',
    },
    {
      status: 409,
      code: 'drive_not_initialized',
      remote: 'The source drive has no committed data.',
      reason: 'drive_not_initialized',
      headline: 'The drive has no saved data yet.',
    },
    {
      status: 400,
      code: 'bad_request',
      remote: 'The maxSizeBytes value must not exceed the Drive quota.',
      reason: 'invalid_request',
      headline: 'The Vercel API rejected the request.',
    },
    {
      status: 402,
      code: 'unpaid_invoice',
      remote: 'Pay the outstanding invoice to fork the drive.',
      reason: 'payment_required',
      headline: "The team's plan or billing blocks the request.",
    },
  ])('shows the cause of a fork error with code $code', async ({
    status,
    code,
    remote,
    reason,
    headline,
  }) => {
    useDrive();
    client.scenario.post('/v1/drives/cache/fork', (_req, res) => {
      res.status(status).json({ error: { code, message: remote } });
    });
    expect(await run('fork', 'cache', 'copy', '--json')).toBe(1);
    const error = jsonError();
    expect(error.reason).toBe(reason);
    expect(error.message).toContain('fork drive cache in app.');
    expect(error.message).toContain(headline);
    expect(error.data.remoteMessage).toBe(remote);
    expect(error.next).toEqual([]);
  });

  it('says to mount the parent when it has no saved data', async () => {
    useDrive();
    client.scenario.post('/v1/drives/cache/fork', (_req, res) => {
      res
        .status(409)
        .json({ error: { code: 'drive_not_initialized', message: 'No data' } });
    });
    expect(await run('fork', 'cache', 'copy')).toBe(1);
    expect(stderr()).toContain('The drive has no saved data yet.');
    expect(stderr()).not.toContain('conflicts with the current drive state');
  });

  it('keeps the parent drive name out of debug logs', async () => {
    useDrive();
    client.scenario.post('/v1/drives/cache/fork', (_req, res) => {
      res.json({ drive: drive('copy') });
    });
    const fetch = vi.spyOn(client, 'fetch');
    expect(await run('fork', 'cache', 'copy', '--json')).toBe(0);
    for (const [path, options] of fetch.mock.calls) {
      if (String(path).startsWith('/v1/drives/cache')) {
        expect(options).toMatchObject({ redactUrl: true });
      }
    }
    expect(
      fetch.mock.calls.some(([path]) => String(path).includes('/fork'))
    ).toBe(true);
  });

  it('writes the fork name to stdout when it is not a terminal', async () => {
    client.stdout.isTTY = false;
    useDrive();
    client.scenario.post('/v1/drives/cache/fork', (_req, res) => {
      res.json({ drive: drive('copy', { parentDriveId: 'drv_cache' }) });
    });
    expect(await run('fork', 'cache', 'copy')).toBe(0);
    expect(stdout()).toBe('copy\n');
  });

  it('keeps a scope placeholder for a personal account selected by email', async () => {
    client.config.currentTeam = undefined;
    client.setArgv('drives', 'list', '--scope', 'me@example.com', '--json');
    expect(await drives(client)).toBe(1);
    expect(stderr()).not.toContain('me@example.com');
    expect(jsonError().next).toEqual([
      expect.objectContaining({
        command: "vercel drives list --project '<PROJECT>' --scope '<SCOPE>'",
      }),
    ]);
  });

  it.each([
    [
      'an email after a team scope',
      ['--scope', 'team_other', '--scope', 'me@example.com'],
    ],
    ['an email given with --team', ['--team', 'me@example.com']],
  ])('names one resolved scope in next steps for %s', async (_case, scope) => {
    client.setArgv('drives', 'list', ...scope, '--json');
    expect(await drives(client)).toBe(1);
    expect(stderr()).not.toContain('me@example.com');
    const [step] = jsonError().next;
    expect(step.command).toBe(
      "vercel drives list --project '<PROJECT>' --scope team_dummy"
    );
  });

  it('prints suggested commands without terminal controls', async () => {
    client.setArgv('drives', 'list', '--project', 'app\u001b[2Kspoof');
    expect(await drives(client)).toBe(1);
    expect(stderr()).not.toContain('\u001b');
  });

  it('keeps the next-page hint free of an email scope and checkout path', async () => {
    client.scenario.get('/v1/drives', (_req, res) => {
      res.json({ drives: [drive()], pagination: { next: 'next-page' } });
    });
    client.setArgv(
      'drives',
      'list',
      '--project',
      'app',
      '--scope',
      'me@example.com',
      '--cwd',
      client.cwd,
      '--limit',
      '1'
    );
    expect(await drives(client)).toBe(0);
    const hint = stderr().match(/Next page:\n\s+(.+)\n/)?.[1] ?? '';
    expect(hint).toMatch(
      /^vercel drives list --limit 1 --next \S+ --scope team_dummy$/
    );
    expect(stderr()).not.toContain('me@example.com');
    expect(hint).not.toContain('--cwd');
  });

  it('prints the create hint without terminal controls from the API', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_\u001b]0;spoof\u0007drives',
      name: 'spoofed',
      accountId: 'team_dummy',
    });
    client.scenario.get('/v1/drives', (_req, res) => {
      res.json({ drives: [], pagination: { next: null } });
    });
    expect(await run('list', '--project', 'spoofed')).toBe(0);
    expect(stderr()).toContain('Create one:');
    expect(stderr()).not.toContain('\u001b');
    expect(stderr()).not.toContain('\u0007');
  });

  it.each([
    'delete',
    'rm',
    'remove',
    'del',
  ])('deletes by ID with the %s alias', async action => {
    useDrive();
    const deleted = useDelete();
    const text = vi.spyOn(client.input, 'text');
    expect(
      await run(
        action,
        'cache',
        '--confirm-name',
        'cache',
        '--scope',
        'team_dummy',
        '--json'
      )
    ).toBe(0);
    expect(deleted).toEqual(['drv_cache']);
    expect(text).not.toHaveBeenCalled();
    expect(JSON.parse(stdout())).toMatchObject({
      results: [{ name: 'cache', id: 'drv_cache', outcome: 'deleted' }],
      summary: { succeeded: 1, failed: 0, unknown: 0 },
    });
    expect(stderr()).toBe('');
  });

  it('requires approval without prompts in JSON mode', async () => {
    useDrive();
    const deleted = useDelete();
    const text = vi.spyOn(client.input, 'text');
    expect(await run('delete', 'cache', '--json')).toBe(2);
    expect(deleted).toEqual([]);
    expect(text).not.toHaveBeenCalled();
    expect(jsonError()).toMatchObject({ reason: 'confirmation_required' });
  });

  it.each([
    'non-interactive',
    'piped stdin',
    'agent',
    'JSON on a terminal',
  ])('does not prompt for deletion in %s mode', async mode => {
    useDrive();
    const deleted = useDelete();
    const text = vi.spyOn(client.input, 'text');
    const confirm = vi.spyOn(client.input, 'confirm');
    if (mode === 'non-interactive') client.nonInteractive = true;
    if (mode === 'piped stdin') client.stdin.isTTY = false;
    if (mode === 'agent') client.isAgent = true;
    expect(
      await run(
        'delete',
        'cache',
        ...(mode.startsWith('JSON') ? ['--json'] : [])
      )
    ).toBe(2);
    expect(deleted).toEqual([]);
    expect(text).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('does not treat redirected stdout as approval', async () => {
    useDrive();
    const deleted = useDelete();
    client.stdout.isTTY = false;
    const text = vi.spyOn(client.input, 'text').mockResolvedValue('');
    expect(await run('delete', 'cache')).toBe(130);
    expect(text).toHaveBeenCalled();
    expect(deleted).toEqual([]);
  });

  it('rejects approval for a different name', async () => {
    useDrive();
    const deleted = useDelete();
    expect(
      await run('delete', 'cache', '--confirm-name', 'copy', '--json')
    ).toBe(2);
    expect(deleted).toEqual([]);
    expect(jsonError().reason).toBe('invalid_arguments');
  });

  it('keeps the sandbox remove alias with a warning', async () => {
    useDrive();
    const deleted = useDelete();
    expect(
      await run(
        'remove',
        'cache',
        '--confirm-name',
        'cache',
        '--scope',
        'team_dummy'
      )
    ).toBe(0);
    expect(deleted).toEqual(['drv_cache']);
    expect(stderr()).toContain('`vercel drives remove` is deprecated.');
    expect(stderr()).toContain('vercel drives delete');
  });

  it('requires the exact drive name interactively', async () => {
    useDrive();
    const deleted = useDelete();
    const text = vi.spyOn(client.input, 'text').mockResolvedValue('cache');
    expect(await run('delete', 'cache')).toBe(0);
    expect(text).toHaveBeenCalledWith({
      message: 'To confirm, type the drive name "cache":',
    });
    expect(deleted).toEqual(['drv_cache']);
    expect(stdout()).toBe('');
    expect(stderr()).toContain('This cannot be undone.');
    expect(stderr()).toMatch(/Drive\s+\S+\/app\/cache\n/);
    expect(stderr()).toMatch(/Project\s+app/);
  });

  it('deletes nothing when confirmation is declined', async () => {
    useDrive();
    const deleted = useDelete();
    vi.spyOn(client.input, 'text').mockResolvedValue('wrong');
    expect(await run('delete', 'cache')).toBe(130);
    expect(deleted).toEqual([]);
    expect(stdout()).toBe('');
  });

  it('requires each name for interactive bulk deletion before deleting anything', async () => {
    useDrive();
    useDrive(drive('copy'));
    const deleted = useDelete();
    const text = vi
      .spyOn(client.input, 'text')
      .mockImplementationOnce(async () => {
        expect(deleted).toEqual([]);
        return 'cache';
      })
      .mockImplementationOnce(async () => {
        expect(deleted).toEqual([]);
        return 'wrong';
      });
    expect(await run('delete', 'cache', 'copy')).toBe(130);
    expect(text).toHaveBeenCalledTimes(2);
    expect(deleted).toEqual([]);
  });

  describe('interactive agent bulk deletion', () => {
    it.each([
      ['--non-interactive=false'],
      ['--no-non-interactive'],
    ])('requires typed confirmation with %j', async (...options) => {
      Object.assign(client.config, {
        cachedTeamSlugs: { team_dummy: { slug: 'acme', savedAt: Date.now() } },
      });
      useDrive();
      useDrive(drive('copy'));
      const deleted = useDelete();
      client.isAgent = true;
      client.nonInteractive = false;
      client.stdin.isTTY = true;
      client.stderr.isTTY = true;
      const text = vi
        .spyOn(client.input, 'text')
        .mockImplementation(async ({ message }) => {
          expect(deleted).toEqual([]);
          return message.includes('"cache"') ? 'cache' : 'copy';
        });
      const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);

      expect(await run('delete', 'cache', 'copy', ...options)).toBe(0);
      expect(text).toHaveBeenNthCalledWith(1, {
        message: 'To confirm, type the drive name "cache":',
      });
      expect(text).toHaveBeenNthCalledWith(2, {
        message: 'To confirm, type the drive name "copy":',
      });
      expect(confirm).not.toHaveBeenCalled();
      expect(stderr()).toContain('acme/app/cache');
      expect(stderr()).toContain('acme/app/copy');
      expect(deleted.sort()).toEqual(['drv_cache', 'drv_copy']);
      expect(stdout()).toBe('');
    });

    it('deletes nothing when the second typed name does not match', async () => {
      useDrive();
      useDrive(drive('copy'));
      const deleted = useDelete();
      client.isAgent = true;
      client.nonInteractive = false;
      const text = vi
        .spyOn(client.input, 'text')
        .mockResolvedValueOnce('cache')
        .mockResolvedValueOnce('wrong');
      const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);

      expect(
        await run('delete', 'cache', 'copy', '--non-interactive=false')
      ).toBe(130);
      expect(text).toHaveBeenCalledTimes(2);
      expect(confirm).not.toHaveBeenCalled();
      expect(deleted).toEqual([]);
      expect(stdout()).toBe('');
    });

    it.each([
      'no opt-in',
      'JSON',
      'piped stdin',
      'CI',
    ])('does not prompt or delete with %s', async mode => {
      useDrive();
      useDrive(drive('copy'));
      const deleted = useDelete();
      client.isAgent = true;
      if (mode === 'piped stdin') client.stdin.isTTY = false;
      if (mode === 'CI') client.nonInteractive = true;
      const text = vi.spyOn(client.input, 'text');
      const confirm = vi.spyOn(client.input, 'confirm');

      expect(
        await run(
          'delete',
          'cache',
          'copy',
          ...(mode === 'no opt-in' ? [] : ['--non-interactive=false']),
          ...(mode === 'JSON' ? ['--json'] : [])
        )
      ).toBe(2);
      expect(text).not.toHaveBeenCalled();
      expect(confirm).not.toHaveBeenCalled();
      expect(deleted).toEqual([]);
      if (mode === 'CI') {
        expect(JSON.parse(stdout()).reason).toBe('confirmation_required');
      } else {
        expect(stdout()).toBe('');
      }
      const preview = mode === 'CI' ? stdout() : stderr();
      expect(preview).toContain('Permanently deletes drive cache');
      expect(preview).toContain('Permanently deletes drive copy');
      expect(preview).toContain('--confirm-name cache --confirm-name copy');
    });
  });

  it.each([
    { currentSandboxName: 'sbx_test' },
    { currentSessionId: 'session_test' },
  ])('lets the API release stale attachments: %j', async attachment => {
    useDrive(drive('cache', attachment));
    const deleted = useDelete();
    expect(
      await run(
        'delete',
        'cache',
        '--confirm-name',
        'cache',
        '--scope',
        'team_dummy',
        '--json'
      )
    ).toBe(0);
    expect(deleted).toEqual(['drv_cache']);
    expect(JSON.parse(stdout()).summary).toMatchObject({
      succeeded: 1,
      failed: 0,
    });
    expect(stderr()).toBe('');
  });

  it.each([
    [403, 'permission_denied'],
    [409, 'conflict'],
  ])('reports deletion error %s returned by the API', async (status, reason) => {
    useDrive(drive('cache', { currentSandboxName: 'sbx_running' }));
    const deleted = useDelete({ drv_cache: status });
    expect(
      await run(
        'delete',
        'cache',
        '--confirm-name',
        'cache',
        '--scope',
        'team_dummy',
        '--json'
      )
    ).toBe(1);
    expect(deleted).toEqual(['drv_cache']);
    expect(JSON.parse(stdout())).toMatchObject({
      results: [{ name: 'cache', outcome: 'failed', error: { reason } }],
      summary: { succeeded: 0, failed: 1 },
    });
    expect(stderr()).toBe('');
  });

  it('checks every target before deletion', async () => {
    useDrive();
    useDrive(drive('copy'), 404);
    const deleted = useDelete();
    expect(
      await run(
        'delete',
        'cache',
        'copy',
        '--confirm-name',
        'cache',
        '--confirm-name',
        'copy',
        '--json'
      )
    ).toBe(1);
    expect(deleted).toEqual([]);
    expect(jsonError()).toMatchObject({
      reason: 'not_found',
      message: "Couldn't find drive copy in app.",
    });
  });

  it('deduplicates targets and reports failures and unknown outcomes', async () => {
    for (const name of ['cache', 'copy', 'other']) useDrive(drive(name));
    const deleted = useDelete({ drv_copy: 409, drv_other: 503 });
    expect(
      await run(
        'delete',
        'cache',
        'copy',
        'other',
        'cache',
        '--confirm-name',
        'cache',
        '--confirm-name',
        'copy',
        '--confirm-name',
        'other',
        '--scope',
        'team_dummy',
        '--json'
      )
    ).toBe(1);
    expect(deleted.sort()).toEqual(['drv_cache', 'drv_copy', 'drv_other']);
    const result = JSON.parse(stdout());
    expect(result.summary).toEqual({
      succeeded: 1,
      failed: 1,
      unknown: 1,
      skipped: 0,
    });
    expect(
      result.results.map((item: { outcome: string }) => item.outcome)
    ).toEqual(['deleted', 'failed', 'unknown']);
    expect(result.results[1].error.reason).toBe('conflict');
    expect(result.results[2].error.reason).toBe('unknown_outcome');
    // The API's reason is kept only as stripped remote text in data.
    expect(result.results[1].error.message).not.toContain('server-secret');
    expect(result.results[1].error.data.remoteMessage).toBe('server-secret');
    expect(result.results[2].error.data.remoteMessage).toBeUndefined();
    expect(stdout()).not.toContain('\u001b');
    expect(stderr()).toBe('');
  });

  describe('deletion scope', () => {
    it.each([
      'human',
      'JSON',
    ])('rejects a linked team mismatch in %s mode', async mode => {
      client.config.currentTeam = 'team_staging';
      useTeams('team_staging');
      linkProject();
      useDrive();
      const deleted = useDelete();
      const fetch = vi.spyOn(client, 'fetch');
      const text = vi.spyOn(client.input, 'text');
      const confirm = vi.spyOn(client.input, 'confirm');
      client.setArgv(
        'drives',
        'delete',
        'cache',
        '--scope',
        'staging',
        '--confirm-name',
        'cache',
        ...(mode === 'JSON' ? ['--json'] : [])
      );

      expect(await drives(client)).toBe(1);
      expect(deleted).toEqual([]);
      expect(
        fetch.mock.calls.some(([path]) => path.startsWith('/v1/drives'))
      ).toBe(false);
      expect(text).not.toHaveBeenCalled();
      expect(confirm).not.toHaveBeenCalled();
      expect(client.config.currentTeam).toBe('team_staging');
      expect(stdout()).toBe('');
      if (mode === 'JSON') {
        expect(jsonError()).toMatchObject({
          reason: 'conflict',
          data: { projectTeamId: 'team_dummy', scopeTeamId: 'team_staging' },
        });
      } else {
        expect(stderr()).toContain(
          'The project does not belong to the selected team.'
        );
      }
    });

    it('allows an approved deletion in the selected team without --project', async () => {
      linkProject();
      useDrive();
      const deleted = useDelete();
      client.setArgv(
        'drives',
        'delete',
        'cache',
        '--scope',
        'staging',
        '--confirm-name',
        'cache',
        '--json'
      );

      expect(await drives(client)).toBe(0);
      expect(deleted).toEqual(['drv_cache']);
      expect(JSON.parse(stdout()).summary.succeeded).toBe(1);
      expect(stderr()).toBe('');
    });
  });

  it('writes deleted drive names to stdout when it is not a terminal', async () => {
    client.stdout.isTTY = false;
    useDrive();
    const deleted = useDelete();
    expect(
      await run(
        'delete',
        'cache',
        '--confirm-name',
        'cache',
        '--scope',
        'team_dummy'
      )
    ).toBe(0);
    expect(deleted).toEqual(['drv_cache']);
    expect(stdout()).toBe('cache\n');
  });

  it('shows the API reason when a deletion fails', async () => {
    useDrive();
    useDelete({ drv_cache: 409 });
    expect(
      await run(
        'delete',
        'cache',
        '--confirm-name',
        'cache',
        '--scope',
        'team_dummy'
      )
    ).toBe(1);
    expect(stderr()).toContain('Vercel API: server-secret');
    expect(stderr()).not.toContain('\u001b');
  });

  it.each([
    ['one drive', ['cache']],
    ['several drives', ['cache', 'copy']],
  ])('names the project in the JSON approval continuation for %s', async (_case, names) => {
    linkProject();
    useDrive();
    useDrive(drive('copy'));
    const deleted = useDelete();
    client.setArgv('drives', 'delete', ...names, '--json');
    expect(await drives(client)).toBe(2);
    expect(deleted).toEqual([]);
    const error = jsonError();
    expect(error.reason).toBe('confirmation_required');
    const [step] = error.next;
    expect(step.command).toContain('--project prj_drives');
    for (const name of names) {
      expect(step.command).toContain(`--confirm-name ${name}`);
    }
    expect(step.argv).toEqual(
      expect.arrayContaining(['--project', 'prj_drives'])
    );
    expect(client.argv).not.toContain('prj_drives');
  });

  it('names the project in the text approval continuation', async () => {
    linkProject();
    useDrive();
    const deleted = useDelete();
    client.stdin.isTTY = false;
    client.setArgv('drives', 'delete', 'cache');
    expect(await drives(client)).toBe(2);
    expect(deleted).toEqual([]);
    expect(stderr()).toContain('Once a person approves, run:');
    expect(stderr()).toContain('--project prj_drives');
  });

  it('pins a typed project name to its ID in the continuation', async () => {
    useDrive();
    useDelete();
    expect(await run('delete', 'cache', '--json')).toBe(2);
    const [step] = jsonError().next;
    expect(step.command.match(/--project/g)).toHaveLength(1);
    expect(step.command).toContain('--project prj_drives');
  });

  it('shows the team slug and project in the preview', async () => {
    Object.assign(client.config, {
      cachedTeamSlugs: { team_dummy: { slug: 'acme', savedAt: Date.now() } },
    });
    useDrive();
    useDelete();
    vi.spyOn(client.input, 'text').mockResolvedValue('cache');
    expect(await run('delete', 'cache')).toBe(0);
    expect(stderr()).toContain('acme/app/cache');
    expect(stderr()).not.toContain('team_dummy/');
  });

  it('keeps drive IDs out of debug logs for deletion', async () => {
    useDrive();
    useDelete();
    const fetch = vi.spyOn(client, 'fetch');
    expect(
      await run(
        'delete',
        'cache',
        '--confirm-name',
        'cache',
        '--scope',
        'team_dummy'
      )
    ).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/v1/drives/drv_cache'),
      expect.objectContaining({ method: 'DELETE', redactUrl: true })
    );
  });

  it('binds an agent approval to the exact drives with a digest', async () => {
    useDrive();
    const deleted = useDelete();
    client.isAgent = true;
    expect(await run('delete', 'cache', '--json')).toBe(2);
    expect(deleted).toEqual([]);
    const [step] = jsonError().next;
    const digest = step.argv[step.argv.indexOf('--effects-digest') + 1];
    expect(digest).toMatch(/^[0-9a-f]{16}$/);
    expect(step.command).toContain(`--effects-digest ${digest}`);
  });

  it('refuses an approval whose digest no longer matches the drive', async () => {
    useDrive();
    const deleted = useDelete();
    client.isAgent = true;
    expect(
      await run(
        'delete',
        'cache',
        '--confirm-name',
        'cache',
        '--effects-digest',
        '0000000000000000',
        '--scope',
        'team_dummy',
        '--json'
      )
    ).toBe(1);
    expect(deleted).toEqual([]);
    expect(jsonError().reason).toBe('effects_changed');
  });

  it('stops an agent that approves without the digest', async () => {
    useDrive();
    const deleted = useDelete();
    client.isAgent = true;
    expect(
      await run(
        'delete',
        'cache',
        '--confirm-name',
        'cache',
        '--scope',
        'team_dummy',
        '--json'
      )
    ).toBe(2);
    expect(deleted).toEqual([]);
    expect(jsonError().next[0].argv).toContain('--effects-digest');
  });

  it('deletes when an agent runs the approved continuation', async () => {
    useDrive();
    useDrive(drive('copy'));
    const deleted = useDelete();
    client.isAgent = true;
    expect(
      await run('delete', 'cache', 'copy', '--scope', 'team_dummy', '--json')
    ).toBe(2);
    const [step] = jsonError().next;
    client.setArgv(...step.argv.slice(1));
    expect(await drives(client)).toBe(0);
    expect(deleted.sort()).toEqual(['drv_cache', 'drv_copy']);
  });

  it('keeps an email scope and checkout path out of the approval command', async () => {
    useDrive();
    useDelete();
    client.setArgv(
      'drives',
      'delete',
      'cache',
      '--project',
      'app',
      '--scope',
      'me@example.com',
      '--cwd',
      client.cwd,
      '--json'
    );
    expect(await drives(client)).toBe(2);
    expect(stderr()).not.toContain('me@example.com');
    const [step] = jsonError().next;
    expect(step.command).not.toContain('--cwd');
    expect(step.command).toContain('--scope team_dummy');
    expect(client.argv).toContain('me@example.com');
  });
});
