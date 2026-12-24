import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import drives from '../../../../src/commands/drives';
import { encodeDriveListCursor } from '../../../../src/util/drives/list-cursor';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const metadata = {
  id: 'drv_cache',
  name: 'cache',
  projectId: 'prj_drives',
  region: 'iad1',
  maxSizeBytes: 1024 ** 4,
  createdAt: Date.UTC(2026, 10, 17, 10),
  updatedAt: Date.UTC(2026, 10, 17, 11),
};

const position = {
  cursor: 'api-next-page',
  projectId: 'prj_drives',
  teamId: 'team_dummy',
  namePrefix: 'cache',
  sortOrder: 'asc' as const,
};

const header =
  'Name\tRegion\tCreated\tUpdated\tSize\tAttached Sandbox\tAttached Session';

describe('drives list pagination and output', () => {
  beforeEach(() => {
    client.reset();
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'prj_drives',
      name: 'app',
      accountId: 'team_dummy',
    });
  });

  afterEach(() => vi.restoreAllMocks());

  function run(...args: string[]) {
    client.setArgv('drives', 'list', ...args);
    return drives(client);
  }

  it('continues a filtered JSON list with only its cursor', async () => {
    const queries: unknown[] = [];
    client.scenario.get('/v1/drives', (req, res) => {
      queries.push(req.query);
      res.json({
        drives: [metadata],
        pagination: {
          count: 1,
          next: req.query.cursor ? null : 'api-next-page',
        },
      });
    });

    expect(
      await run(
        '--project',
        'app',
        '--name-prefix',
        'cache',
        '--sort-order',
        'asc',
        '--json'
      )
    ).toBe(0);
    const firstOutput = client.stdout.getFullOutput();
    const next = JSON.parse(firstOutput).pagination.next;
    expect(next).not.toBe('api-next-page');

    expect(await run('--next', next, '--json')).toBe(0);
    expect(queries).toEqual([
      {
        teamId: 'team_dummy',
        projectId: 'prj_drives',
        limit: '50',
        namePrefix: 'cache',
        sortBy: 'name',
        sortOrder: 'asc',
      },
      {
        teamId: 'team_dummy',
        projectId: 'prj_drives',
        limit: '50',
        cursor: 'api-next-page',
        namePrefix: 'cache',
        sortBy: 'name',
        sortOrder: 'asc',
      },
    ]);
    expect(
      JSON.parse(client.stdout.getFullOutput().slice(firstOutput.length))
    ).toEqual({ drives: [metadata], pagination: { next: null } });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    ['--name-prefix', 'other'],
    ['--name-prefix', ''],
    ['--sort-order', 'desc'],
  ])('rejects a conflicting %s before requests', async (...args) => {
    const fetch = vi.spyOn(client, 'fetch');
    expect(
      await run('--next', encodeDriveListCursor(position), '--json', ...args)
    ).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput()).reason).toBe(
      'invalid_arguments'
    );
  });

  it.each([
    '',
    'api-cursor',
    Buffer.from('{').toString('base64url'),
    Buffer.from(
      JSON.stringify({ ...position, command: 'projects list', version: 1 })
    ).toString('base64url'),
  ])('rejects an invalid cursor before requests: %j', async cursor => {
    const fetch = vi.spyOn(client, 'fetch');
    expect(await run(`--next=${cursor}`, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput()).reason).toBe(
      'invalid_arguments'
    );
  });

  it.each([
    { projectId: 'prj_other' },
    { teamId: 'team_other' },
  ])('rejects a cursor for another context: %j', async context => {
    const fetch = vi.spyOn(client, 'fetch');
    expect(
      await run(
        '--project',
        'app',
        '--next',
        encodeDriveListCursor({ ...position, ...context }),
        '--json'
      )
    ).toBe(2);
    expect(
      fetch.mock.calls.some(([path]) => String(path).startsWith('/v1/drives'))
    ).toBe(false);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput()).reason).toBe(
      'invalid_arguments'
    );
  });

  it('writes exact tab-separated columns and ISO dates to redirected stdout', async () => {
    client.stdout.isTTY = false;
    client.scenario.get('/v1/drives', (_req, res) => {
      res.json({
        drives: [metadata],
        pagination: { count: 1, next: null },
      });
    });

    expect(await run('--project', 'app')).toBe(0);
    expect(client.stdout.getFullOutput()).toBe(
      `${header}\ncache\tiad1\t2026-11-17T10:00:00.000Z\t2026-11-17T11:00:00.000Z\t1TB\t-\t-\n`
    );
  });

  it('keeps terminal controls out of redirected columns', async () => {
    client.stdout.isTTY = false;
    client.scenario.get('/v1/drives', (_req, res) => {
      res.json({
        drives: [{ ...metadata, name: 'cache\t\u001b[31m\nspoof\u202E' }],
        pagination: { count: 1, next: null },
      });
    });

    expect(await run('--project', 'app')).toBe(0);
    const cells = client.stdout
      .getFullOutput()
      .trimEnd()
      .split('\n')[1]
      .split('\t');
    expect(cells).toHaveLength(7);
    expect(cells[0]).toBe('cache\\nspoof');
    expect(client.stdout.getFullOutput()).not.toContain('\u001b');
    expect(client.stdout.getFullOutput()).not.toContain('\u202E');
  });

  it.each([
    true,
    false,
  ])('keeps empty-state prose on stderr with stdout TTY=%s', async isTTY => {
    client.stdout.isTTY = isTTY;
    client.scenario.get('/v1/drives', (_req, res) => {
      res.json({ drives: [], pagination: { count: 0, next: null } });
    });

    expect(await run('--project', 'app')).toBe(0);
    expect(client.stdout.getFullOutput()).toBe(isTTY ? '' : `${header}\n`);
    expect(client.stderr.getFullOutput()).toContain('  No drives in app.\n');
  });

  it('says there are no more drives on an empty later page', async () => {
    client.scenario.get('/v1/drives', (_req, res) => {
      res.json({ drives: [], pagination: { count: 0, next: null } });
    });

    expect(
      await run('--project', 'app', '--next', encodeDriveListCursor(position))
    ).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('No more drives.');
    expect(client.stderr.getFullOutput()).not.toContain('No drives in');
    expect(client.stderr.getFullOutput()).not.toContain('Create one');
  });
});
