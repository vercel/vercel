import { join } from 'node:path';
import { outputJsonSync } from 'fs-extra';
import { afterEach, describe, expect, it, vi } from 'vitest';
import drives from '../../../../src/commands/drives';
import { client } from '../../../mocks/client';
import { createTeam } from '../../../mocks/team';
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

function useDrive() {
  client.scenario.get('/v1/drives/cache', (_req, res) => {
    res.json({
      drive: {
        id: 'drv_cache',
        name: 'cache',
        projectId: 'prj_drives',
        region: 'iad1',
        maxSizeBytes: 1024 ** 4,
        createdAt: 0,
        updatedAt: 0,
      },
    });
  });
}

function useRemove(
  respond: (attempt: number) => { status: number; body: unknown } = () => ({
    status: 200,
    body: {},
  })
) {
  const removals: { query: unknown; body: unknown }[] = [];
  client.scenario.post('/v1/drives/:name/fs/rm', (req, res) => {
    expect(req.params.name).toBe('cache');
    removals.push({ query: req.query, body: req.body });
    const { status, body } = respond(removals.length);
    if (status === 429) res.set('retry-after', '0');
    res.status(status).json(body);
  });
  return removals;
}

function remove(...args: string[]) {
  return run('files', 'delete', 'cache', ...args);
}

// A 429 without a usable Retry-After waits a second before the change is
// sent again.
vi.mock('../../../../src/util/sleep', () => ({ default: async () => {} }));

const APPROVED = ['--confirm-name', '/data', '--scope', 'team_dummy'];

describe('drives files delete', () => {
  useDriveFsSetup();

  it.each([
    'delete',
    'rm',
    'del',
  ])('deletes a directory with the %s alias and flushes the drive', async action => {
    useDrive();
    const removals = useRemove();
    const flushes = useFlush();

    expect(
      await run(
        'files',
        action,
        'cache',
        'data',
        '--recursive',
        '--if-revision',
        'flush_previous',
        ...APPROVED,
        '--json'
      )
    ).toBe(0);
    expect(removals).toEqual([
      {
        query: { teamId: 'team_dummy', projectId: 'prj_drives' },
        body: { path: '/data', recursive: true, ifRevision: 'flush_previous' },
      },
    ]);
    expect(flushes).toHaveLength(1);
    expect(JSON.parse(stdout())).toEqual({
      file: { drive: 'cache', path: '/data', recursive: true },
      flushed: true,
      revision: REVISION,
      outcome: 'deleted',
    });
  });

  it('asks before deleting on a terminal', async () => {
    useDrive();
    const removals = useRemove();
    useFlush();
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);

    expect(await remove('/data/report.csv')).toBe(0);
    expect(confirm).toHaveBeenCalledWith(
      'Delete file /data/report.csv?',
      false
    );
    expect(removals).toEqual([
      expect.objectContaining({ body: { path: '/data/report.csv' } }),
    ]);
    expect(stderr()).toContain(
      'Permanently deletes /data/report.csv from drive cache.'
    );
    expect(stderr()).toContain('This cannot be undone.');
    expect(stderr()).toMatch(/Deleted\s+\/data\/report\.csv/);
    expect(stderr()).toMatch(new RegExp(`Revision\\s+${REVISION}`));
  });

  it('deletes nothing when the prompt is declined', async () => {
    useDrive();
    const removals = useRemove();
    const flushes = useFlush();
    vi.spyOn(client.input, 'confirm').mockResolvedValue(false);

    expect(await remove('/data', '--recursive')).toBe(130);
    expect(removals).toEqual([]);
    expect(flushes).toEqual([]);
    expect(stdout()).toBe('');
  });

  it.each([
    'non-interactive',
    'piped stdin',
    'agent',
    'JSON on a terminal',
  ])('requires approval without prompts in %s mode', async mode => {
    useDrive();
    const removals = useRemove();
    const confirm = vi.spyOn(client.input, 'confirm');
    if (mode === 'non-interactive') client.nonInteractive = true;
    if (mode === 'piped stdin') client.stdin.isTTY = false;
    if (mode === 'agent') client.isAgent = true;

    expect(
      await remove('/data', ...(mode.startsWith('JSON') ? ['--json'] : []))
    ).toBe(2);
    expect(removals).toEqual([]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('names the path, the team, the project, and the flush in the approval', async () => {
    Object.assign(client.config, {
      cachedTeamSlugs: { team_dummy: { slug: 'acme', savedAt: Date.now() } },
    });
    useDrive();
    useRemove();

    expect(await remove('/data', '--recursive', '--no-flush', '--json')).toBe(
      2
    );
    const error = jsonError();
    expect(error).toMatchObject({
      reason: 'confirmation_required',
      data: {
        noun: 'directory',
        target: '/data',
        effects: [
          'Team: acme (team_dummy).',
          'Project: app (prj_drives).',
          'Permanently deletes /data and everything in it from drive cache.',
          'Leaves the deletion pending until the drive is flushed.',
          'This cannot be undone.',
        ],
      },
    });
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining(['--confirm-name', '/data', '--project'])
    );
    expect(error.next[0].argv).toContain('prj_drives');
  });

  it('shows the team a linked project resolves to in the prompt', async () => {
    createTeam('team_other', 'other');
    outputJsonSync(join(client.cwd, '.vercel/project.json'), {
      orgId: 'team_other',
      projectId: 'prj_drives',
      projectName: 'app',
    });
    useDrive();
    useRemove();
    useFlush();
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);

    client.setArgv('drives', 'files', 'delete', 'cache', '/data/report.csv');

    expect(await drives(client)).toBe(0);
    expect(confirm).toHaveBeenCalled();
    const prompt = stderr().slice(0, stderr().indexOf('Deleted'));
    expect(prompt).toContain('Team: other (team_other).');
    expect(prompt).toContain('Project: app (prj_drives).');
  });

  it('rejects approval for another path', async () => {
    useDrive();
    const removals = useRemove();

    expect(await remove('/data', '--confirm-name', '/other', '--json')).toBe(2);
    expect(removals).toEqual([]);
    expect(jsonError().reason).toBe('invalid_arguments');
  });

  it('needs the project named for --confirm-name to approve', async () => {
    outputJsonSync(join(client.cwd, '.vercel/project.json'), {
      orgId: 'team_dummy',
      projectId: 'prj_drives',
    });
    useDrive();
    const removals = useRemove();
    client.nonInteractive = true;
    client.setArgv(
      'drives',
      'files',
      'delete',
      'cache',
      '/data',
      ...APPROVED,
      '--json'
    );

    expect(await drives(client)).toBe(2);
    expect(removals).toEqual([]);
    const error = jsonError();
    expect(error.reason).toBe('confirmation_required');
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining(['--project', 'prj_drives', '--confirm-name'])
    );
  });

  it('needs the team for --confirm-name with a project name', async () => {
    createTeam('team_other');
    outputJsonSync(join(client.cwd, '.vercel/project.json'), {
      orgId: 'team_other',
      projectId: 'prj_other',
      projectName: 'app',
    });
    useDrive();
    const removals = useRemove();
    client.nonInteractive = true;
    client.setArgv(
      'drives',
      'files',
      'delete',
      'cache',
      '/data',
      '--project',
      'app',
      '--confirm-name',
      '/data',
      '--json'
    );

    expect(await drives(client)).toBe(2);
    expect(removals).toEqual([]);
    expect(jsonError().reason).toBe('confirmation_required');
  });

  it('approves with --confirm-name for a project named by ID', async () => {
    createTeam('team_other');
    useDrive();
    const removals = useRemove();
    useFlush();
    client.nonInteractive = true;
    client.setArgv(
      'drives',
      'files',
      'delete',
      'cache',
      '/data',
      '--project',
      'prj_drives',
      '--confirm-name',
      '/data',
      '--json'
    );

    expect(await drives(client)).toBe(0);
    expect(removals).toHaveLength(1);
  });

  it('approves with --confirm-name for a project pinned in the environment', async () => {
    vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
    vi.stubEnv('VERCEL_PROJECT_ID', 'prj_drives');
    useDrive();
    const removals = useRemove();
    useFlush();
    client.nonInteractive = true;
    client.setArgv(
      'drives',
      'files',
      'delete',
      'cache',
      '/data',
      ...APPROVED,
      '--json'
    );

    expect(await drives(client)).toBe(0);
    expect(removals).toHaveLength(1);
  });

  it('binds an agent approval to the drive and path with a digest', async () => {
    useDrive();
    const removals = useRemove();
    useFlush();
    client.isAgent = true;

    expect(await remove('/data', '--recursive', '--json')).toBe(2);
    expect(removals).toEqual([]);
    const [step] = jsonError().next;
    expect(step.argv).toContain('--effects-digest');
    client.setArgv(...step.argv.slice(1));
    expect(await drives(client)).toBe(0);
    expect(removals).toHaveLength(1);
  });

  describe('a path with shell text', () => {
    const platform = process.platform;
    const setPlatform = (value: string) =>
      Object.defineProperty(process, 'platform', { value });

    afterEach(() => {
      setPlatform(platform);
    });

    it('is quoted in the approval command on POSIX shells', async () => {
      setPlatform('linux');
      useDrive();
      useRemove();

      expect(await remove('/a&calc', '--json')).toBe(2);
      const [step] = jsonError().next;
      expect(step.command).toBe(
        "vercel drives files delete cache '/a&calc' --json --project prj_drives --confirm-name '/a&calc' --effects-digest " +
          step.argv[step.argv.indexOf('--effects-digest') + 1]
      );
      expect(step.when).not.toContain('<VALUE>');
    });

    it('is a placeholder in the approval command on Windows', async () => {
      setPlatform('win32');
      useDrive();
      const removals = useRemove();
      useFlush();
      client.isAgent = true;

      expect(await remove('/a&calc', '--json')).toBe(2);
      const [step] = jsonError().next;
      expect(step.command).toBe(
        'vercel drives files delete cache <VALUE> --json --project prj_drives --confirm-name <VALUE> --effects-digest ' +
          step.argv[step.argv.indexOf('--effects-digest') + 1]
      );
      expect(step.when).toContain(
        'Replace each <VALUE> with the value it stands for.'
      );
      expect(step.argv).toEqual(
        expect.arrayContaining(['/a&calc', '--confirm-name'])
      );
      client.setArgv(...step.argv.slice(1));
      expect(await drives(client)).toBe(0);
      expect(removals).toMatchObject([{ body: { path: '/a&calc' } }]);
    });

    it('keeps a path with a space whole in the approval command on Windows', async () => {
      setPlatform('win32');
      useDrive();
      useRemove();
      const path = '/a --api=evil.example';

      expect(await remove(path, '--json')).toBe(2);
      const [step] = jsonError().next;
      expect(step.command).toContain(
        `delete cache "${path}" --json --project prj_drives --confirm-name "${path}" --effects-digest`
      );
      expect(step.when).not.toContain('<VALUE>');
    });

    it('is a placeholder in the printed approval command on Windows', async () => {
      setPlatform('win32');
      useDrive();
      useRemove();
      client.stdin.isTTY = false;

      expect(await remove('/a&calc')).toBe(2);
      expect(stderr()).toMatch(
        /Once a person approves, run:\n {4}vercel drives files delete cache <VALUE> .*--confirm-name <VALUE>.*\n {2}Replace each <VALUE> with the value it stands for\.\n/
      );
      expect(stderr()).not.toContain("'/a&calc'");
    });
  });

  it('refuses an agent approval whose digest no longer matches', async () => {
    useDrive();
    const removals = useRemove();
    client.isAgent = true;

    expect(
      await remove(
        '/data',
        ...APPROVED,
        '--effects-digest',
        '0000000000000000',
        '--json'
      )
    ).toBe(1);
    expect(removals).toEqual([]);
    expect(jsonError().reason).toBe('effects_changed');
  });

  it('leaves the deletion pending with --no-flush', async () => {
    useDrive();
    useRemove();
    const flushes = useFlush();

    expect(await remove('/data', ...APPROVED, '--no-flush')).toBe(0);
    expect(flushes).toEqual([]);
    expect(stderr()).toMatch(/Pending\s+until the drive is flushed/);
  });

  it.each([
    [['/']],
    [['/a/../b']],
    [['/a', '--if-revision', '']],
    [[]],
  ])('rejects %j before any request', async args => {
    const fetch = vi.spyOn(client, 'fetch');

    expect(await remove(...args, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError().reason).toBe('invalid_arguments');
  });

  it('reports a missing drive before asking', async () => {
    client.scenario.get('/v1/drives/cache', (_req, res) => {
      res.status(404).json({ error: { code: 'not_found', message: 'nope' } });
    });
    const removals = useRemove();

    expect(await remove('/data', ...APPROVED, '--json')).toBe(1);
    expect(removals).toEqual([]);
    expect(jsonError().reason).toBe('not_found');
  });

  it('suggests --recursive for a directory that is not empty', async () => {
    useDrive();
    useRemove(() => fsError(409, 'ENOTEMPTY'));

    expect(await remove('/data', ...APPROVED, '--json')).toBe(1);
    const error = jsonError();
    expect(error.message).toBe(
      "Can't delete /data in drive cache. It's a directory that isn't empty."
    );
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining([
        'files',
        'delete',
        'cache',
        '/data',
        '--recursive',
      ])
    );
  });

  it('keeps --if-revision, --no-flush and the project in the --recursive suggestion', async () => {
    useDrive();
    useRemove(() => fsError(409, 'ENOTEMPTY'));

    expect(
      await remove(
        '/data',
        ...APPROVED,
        '--if-revision',
        'flush_previous',
        '--no-flush',
        '--json'
      )
    ).toBe(1);
    expect(jsonError().next[0].argv).toEqual(
      expect.arrayContaining([
        '--recursive',
        '--if-revision',
        'flush_previous',
        '--no-flush',
        '--project',
        'prj_drives',
      ])
    );
  });

  it('reports a missing path', async () => {
    useDrive();
    useRemove(() => fsError(404, 'ENOENT'));

    expect(await remove('/data', ...APPROVED, '--json')).toBe(1);
    expect(jsonError().message).toBe("Couldn't find /data in drive cache.");
  });

  it('does not send the deletion again after a 500', async () => {
    useDrive();
    const removals = useRemove(() => fsError(500, 'internal_error'));

    expect(await remove('/data', ...APPROVED, '--json')).toBe(1);
    expect(removals).toHaveLength(1);
    expect(jsonError()).toMatchObject({
      reason: 'unknown_outcome',
      data: { remote: 'unknown' },
    });
  });

  it('sends the deletion again after a 429', async () => {
    useDrive();
    const removals = useRemove(attempt =>
      attempt === 1 ? fsError(429, 'rate_limited') : { status: 200, body: {} }
    );
    useFlush();

    expect(await remove('/data', ...APPROVED, '--json')).toBe(0);
    expect(removals).toHaveLength(2);
  });

  it('reports a revision conflict', async () => {
    useDrive();
    useRemove(() => ({
      status: 409,
      body: {
        error: { code: 'revision_conflict', message: 'x', pending: false },
      },
    }));

    expect(
      await remove('/data', ...APPROVED, '--if-revision', 'flush_old', '--json')
    ).toBe(1);
    expect(jsonError()).toMatchObject({
      reason: 'conflict',
      data: { pending: false },
    });
  });

  it('ties the digest to whether the drive is flushed', async () => {
    useDrive();
    const removals = useRemove();
    client.isAgent = true;

    expect(await remove('/data', '--no-flush', '--json')).toBe(2);
    const [step] = jsonError().next;
    const digest = step.argv[step.argv.indexOf('--effects-digest') + 1];
    expect(
      await remove('/data', ...APPROVED, '--effects-digest', digest, '--json')
    ).toBe(1);
    expect(removals).toEqual([]);
    expect(client.stderr.getFullOutput()).toContain('effects_changed');
  });

  it.each([
    ['drive_busy', 409, 'conflict'],
    ['not_ready', 503, 'api_error'],
  ])('reports %s without sending the deletion again', async (code, status, reason) => {
    useDrive();
    const removals = useRemove(() => fsError(status, code));

    expect(await remove('/data', ...APPROVED, '--json')).toBe(1);
    expect(removals).toHaveLength(1);
    expect(jsonError().reason).toBe(reason);
  });
});
