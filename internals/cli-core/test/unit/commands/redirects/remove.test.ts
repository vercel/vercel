import { describe, expect, it, beforeEach, vi } from 'vitest';
import { client } from '../../../mocks/client';
import redirects from '../../../../src/commands/redirects';
import { effectsDigest } from '../../../../src/util/approval';
import { useUser } from '../../../mocks/user';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

const PROJECT = 'redirects-test';

function setupProject() {
  useUser();
  useTeams('team_dummy');
  const { project } = useProject({
    ...defaultProject,
    id: PROJECT,
    name: PROJECT,
  });
  client.scenario.get('/v9/projects/:projectNameOrId', (_req, res) => {
    res.json(project);
  });
  client.cwd = setupUnitFixture('commands/redirects');
}

describe('redirects remove', () => {
  let deleted: string[][];
  let promoted: string[];

  beforeEach(() => {
    deleted = [];
    promoted = [];
    setupProject();
  });

  function useDelete(options?: { redirectCount?: number }) {
    client.scenario.delete('/v1/bulk-redirects', (req, res) => {
      deleted.push(req.body.redirects);
      res.json({
        alias: 'test-alias.vercel.app',
        version: {
          id: 'version-1',
          name: 'Test Version',
          redirectCount: options?.redirectCount ?? 0,
        },
      });
    });
  }

  function usePromote() {
    client.scenario.post('/v1/bulk-redirects/versions', (req, res) => {
      promoted.push(req.body.id);
      res.json({
        version: { id: 'version-1', name: 'Test Version', isLive: true },
      });
    });
  }

  function setup(options?: { hasStaging?: boolean }) {
    mockGetVersions(options);
    mockGetRedirects();
    useDelete();
    usePromote();
  }

  function asAgent() {
    client.isAgent = true;
    client.nonInteractive = true;
    (client.stdin as any).isTTY = false;
  }

  const effects = [
    'Stages the removal of redirect "/old-path" (to "/new-path", 308) for project redirects-test.',
    'Nothing is live until the staged changes are promoted.',
  ];
  const digest = effectsDigest({
    projectId: PROJECT,
    version: null,
    source: '/old-path',
    destination: '/new-path',
    statusCode: 308,
    caseSensitive: false,
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      client.setArgv('redirects', 'remove', '--help');
      await expect(redirects(client)).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'redirects:remove' },
      ]);
    });
  });

  describe('a person at a terminal', () => {
    it('shows the redirect, removes it on yes, and offers to promote', async () => {
      setup();
      client.setArgv('redirects', 'remove', '/old-path');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Removing redirect:');
      await expect(client.stderr).toOutput('/old-path → /new-path');
      await expect(client.stderr).toOutput(
        'Remove a redirect for project redirects-test?'
      );
      expect(client.stderr.getFullOutput()).toContain(effects[0]);
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput('Redirect removed');
      await expect(client.stderr).toOutput(
        'This is the only staged change. Do you want to promote it to production now?'
      );
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput('Version promoted to production');
      expect(await exitCodePromise).toEqual(0);
      expect(deleted).toEqual([['/old-path']]);
      expect(promoted).toEqual(['version-1']);
    });

    it('removes nothing and exits 0 when they answer no', async () => {
      setup();
      client.setArgv('redirects', 'remove', '/old-path');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Remove a redirect for project');
      client.stdin.write('n\n');

      expect(await exitCodePromise).toEqual(0);
      expect(deleted).toEqual([]);
      expect(promoted).toEqual([]);
    });

    it('does not promote when they decline the offer', async () => {
      setup();
      client.setArgv('redirects', 'remove', '/old-path');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Remove a redirect for project');
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput('promote it to production now?');
      client.stdin.write('n\n');

      expect(await exitCodePromise).toEqual(0);
      expect(deleted).toEqual([['/old-path']]);
      expect(promoted).toEqual([]);
    });

    it('keeps --yes working, with a deprecation warning and the promote offer', async () => {
      setup();
      client.setArgv('redirects', 'remove', '/old-path', '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Redirect removed');
      await expect(client.stderr).toOutput('promote it to production now?');
      client.stdin.write('n\n');

      expect(await exitCodePromise).toEqual(0);
      expect(deleted).toEqual([['/old-path']]);
      expect(promoted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name redirects-test.'
      );
    });

    it('warns about other staged changes instead of offering to promote', async () => {
      setup({ hasStaging: true });
      client.setArgv('redirects', 'remove', '/old-path', '--yes');

      expect(await redirects(client)).toEqual(0);
      expect(deleted).toEqual([['/old-path']]);
      expect(client.stderr.getFullOutput()).toContain(
        'There are other staged changes'
      );
      expect(promoted).toEqual([]);
    });

    it('removes the redirect a person approved even if it changed meanwhile, as before', async () => {
      mockGetVersions();
      let reads = 0;
      client.scenario.get('/v1/bulk-redirects', (_req, res) => {
        res.json({
          redirects: [
            {
              source: '/old-path',
              destination: reads++ === 0 ? '/new-path' : '/elsewhere',
              statusCode: 308,
            },
          ],
        });
      });
      useDelete();
      client.setArgv('redirects', 'remove', '/old-path');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Remove a redirect for project');
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput('promote it to production now?');
      client.stdin.write('n\n');

      expect(await exitCodePromise).toEqual(0);
      expect(deleted).toEqual([['/old-path']]);
      expect(client.stderr.getFullOutput()).not.toContain('while you decided');
    });

    it.each([
      ['y', [['/old-path']]],
      ['n', []],
    ])('keeps reading a piped %s', async (answer, expected) => {
      setup();
      client.stdin.isTTY = false;
      client.setArgv('redirects', 'remove', '/old-path');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput(
        'Remove a redirect for project redirects-test? (y/N)'
      );
      client.stdin.write(`${answer}\n`);
      if (answer === 'y') {
        await expect(client.stderr).toOutput('promote it to production now?');
        client.stdin.write('n\n');
      }

      expect(await exitCodePromise).toEqual(0);
      expect(deleted).toEqual(expected);
    });
  });

  describe('approval', () => {
    it('keeps the action_required JSON a script got with --non-interactive, with exit 1', async () => {
      setup();
      client.nonInteractive = true;
      client.setArgv('redirects', 'remove', '/old-path', '--non-interactive');

      expect(await redirects(client)).toEqual(1);
      expect(deleted).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
      });
      expect(payload.next[0].command).toContain(
        '--confirm-name redirects-test'
      );
      expect(payload.next[0].command).not.toContain('--yes');
    });

    it('keeps --yes working in non-interactive mode, with the warning in the JSON', async () => {
      setup();
      client.nonInteractive = true;
      client.setArgv('redirects', 'remove', '/old-path', '--yes');

      expect(await redirects(client)).toEqual(0);
      expect(deleted).toEqual([['/old-path']]);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json).toMatchObject({
        status: 'ok',
        removed: { source: '/old-path' },
        version: { id: 'version-1' },
      });
      expect(json.next[0].command).toContain('redirects promote version-1');
      expect(json.warnings).toEqual([
        expect.objectContaining({
          reason: 'deprecated',
          message: expect.stringContaining('--yes is deprecated'),
        }),
      ]);
      expect(promoted).toEqual([]);
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      setup();
      asAgent();
      client.setArgv('redirects', 'remove', '/old-path', ...flags);

      expect(await redirects(client)).toEqual(2);
      expect(deleted).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'change',
          noun: 'project',
          target: PROJECT,
          effects,
          effectsDigest: digest,
        },
      });
      expect(payload.next[0].command).toBe(
        `vercel redirects remove /old-path --confirm-name ${PROJECT} --effects-digest ${digest}`
      );
    });

    it('removes the redirect for an agent with --confirm-name and the digest, without promoting', async () => {
      setup();
      asAgent();
      client.setArgv(
        'redirects',
        'remove',
        '/old-path',
        '--confirm-name',
        PROJECT,
        '--effects-digest',
        digest
      );

      expect(await redirects(client)).toEqual(0);
      expect(deleted).toEqual([['/old-path']]);
      expect(promoted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput()).status).toBe('ok');
    });

    it('stops an agent that names the project but not the digest', async () => {
      setup();
      asAgent();
      client.setArgv(
        'redirects',
        'remove',
        '/old-path',
        '--confirm-name',
        PROJECT
      );

      expect(await redirects(client)).toEqual(2);
      expect(deleted).toEqual([]);
    });

    it('removes nothing for an agent whose digest is for another redirect', async () => {
      setup();
      asAgent();
      client.setArgv(
        'redirects',
        'remove',
        '/old-path',
        '--confirm-name',
        PROJECT,
        '--effects-digest',
        effectsDigest({
          projectId: PROJECT,
          source: '/old-path',
          destination: '/somewhere-else',
          statusCode: 308,
          caseSensitive: false,
        })
      );

      expect(await redirects(client)).toEqual(1);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'effects_changed',
      });
    });

    it('removes nothing when --confirm-name names another project', async () => {
      setup();
      client.setArgv(
        'redirects',
        'remove',
        '/old-path',
        '--confirm-name',
        'other'
      );

      expect(await redirects(client)).toEqual(2);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "other", not the project name "redirects-test". Nothing was changed.'
      );
    });

    it('gives a script using --confirm-name the promote command, not a prompt', async () => {
      setup();
      client.stdin.isTTY = false;
      client.setArgv(
        'redirects',
        'remove',
        '/old-path',
        '--confirm-name',
        PROJECT
      );

      expect(await redirects(client)).toEqual(0);
      expect(deleted).toEqual([['/old-path']]);
      expect(promoted).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('promote it to production now?');
      expect(stderr).toContain('vercel redirects promote version-1');
      expect(stderr).not.toContain('--yes');
      expect(stderr).not.toContain('--confirm-name');
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      setup();
      client.stdin.isTTY = false;
      client.setArgv(
        'redirects',
        'remove',
        '/old-path',
        '--confirm-name',
        PROJECT
      );

      expect(await redirects(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:remove', value: 'remove' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });

    it('redacts --effects-digest in telemetry', async () => {
      setup();
      asAgent();
      client.setArgv(
        'redirects',
        'remove',
        '/old-path',
        '--confirm-name',
        PROJECT,
        '--effects-digest',
        digest
      );

      expect(await redirects(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:remove', value: 'remove' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'option:effects-digest', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });

    it('tracks --yes', async () => {
      setup();
      client.nonInteractive = true;
      client.setArgv('redirects', 'remove', '/old-path', '--yes');

      expect(await redirects(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:remove', value: 'remove' },
        { key: 'flag:yes', value: 'TRUE' },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });
  });

  describe('a staged version', () => {
    const staging = {
      id: 'staging-1',
      name: 'staging-1',
      isStaging: true,
      isLive: false,
      lastModified: 1_700_000_100_000,
    };
    const live = {
      id: 'live-1',
      name: 'live-1',
      isStaging: false,
      isLive: true,
      lastModified: 1_700_000_000_000,
    };
    const stagedDigest = (version = staging) =>
      effectsDigest({
        projectId: PROJECT,
        version: { id: version.id, lastModified: version.lastModified },
        source: '/old-path',
        destination: '/staged-path',
        statusCode: 307,
        caseSensitive: false,
      });
    let versionReads: unknown[];

    // Production has `/old-path` → `/new-path` (308); staging edited it to
    // `/staged-path` (307). The API removes from the staged version.
    function useStagedEdit(versions: () => object[] = () => [staging, live]) {
      versionReads = [];
      client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
        res.json({ versions: versions() });
      });
      client.scenario.get('/v1/bulk-redirects', (req, res) => {
        versionReads.push(req.query.versionId);
        const staged = req.query.versionId === 'staging-1';
        res.json({
          redirects: [
            {
              source: '/old-path',
              destination: staged ? '/staged-path' : '/new-path',
              statusCode: staged ? 307 : 308,
            },
          ],
        });
      });
      useDelete();
    }

    it('previews and digests the staged redirect, not production', async () => {
      useStagedEdit();
      asAgent();
      client.setArgv('redirects', 'remove', '/old-path');

      expect(await redirects(client)).toEqual(2);
      expect(deleted).toEqual([]);
      expect(versionReads).toEqual(['staging-1']);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.data.effects[0]).toBe(
        'Stages the removal of redirect "/old-path" (to "/staged-path", 307) for project redirects-test.'
      );
      expect(payload.data.effectsDigest).toBe(stagedDigest());
    });

    it('removes nothing for an agent whose digest is for the production redirect', async () => {
      useStagedEdit();
      asAgent();
      client.setArgv(
        'redirects',
        'remove',
        '/old-path',
        '--confirm-name',
        PROJECT,
        '--effects-digest',
        effectsDigest({
          projectId: PROJECT,
          version: { id: live.id, lastModified: live.lastModified },
          source: '/old-path',
          destination: '/new-path',
          statusCode: 308,
          caseSensitive: false,
        })
      );

      expect(await redirects(client)).toEqual(1);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'effects_changed',
      });
    });

    it('removes the staged redirect for an agent with the staged digest', async () => {
      useStagedEdit();
      asAgent();
      client.setArgv(
        'redirects',
        'remove',
        '/old-path',
        '--confirm-name',
        PROJECT,
        '--effects-digest',
        stagedDigest()
      );

      expect(await redirects(client)).toEqual(0);
      expect(deleted).toEqual([['/old-path']]);
    });

    it('goes stale when another change is staged after the preview', async () => {
      useStagedEdit(() => [
        { ...staging, lastModified: 1_700_000_200_000 },
        live,
      ]);
      asAgent();
      client.setArgv(
        'redirects',
        'remove',
        '/old-path',
        '--confirm-name',
        PROJECT,
        '--effects-digest',
        stagedDigest()
      );

      expect(await redirects(client)).toEqual(1);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'effects_changed',
      });
    });

    it('finds a redirect that exists only in the staged version', async () => {
      const reads: unknown[] = [];
      client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
        res.json({ versions: [staging, live] });
      });
      client.scenario.get('/v1/bulk-redirects', (req, res) => {
        reads.push(req.query.versionId);
        const staged = req.query.versionId === 'staging-1';
        res.json({
          redirects: staged
            ? [{ source: '/staged-only', destination: '/new', statusCode: 307 }]
            : [],
        });
      });
      useDelete();
      asAgent();
      client.setArgv('redirects', 'remove', '/staged-only');

      expect(await redirects(client)).toEqual(2);
      expect(deleted).toEqual([]);
      expect(reads).toEqual(['staging-1']);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.reason).toBe('confirmation_required');
      expect(payload.data.effects[0]).toBe(
        'Stages the removal of redirect "/staged-only" (to "/new", 307) for project redirects-test.'
      );
    });

    it('points at the staged redirects when the source is not found there', async () => {
      useStagedEdit();
      client.setArgv('redirects', 'remove', '/missing');

      expect(await redirects(client)).toEqual(1);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        'Run vercel redirects list --staging to see available redirects.'
      );
    });

    it('removes for a person even if a change is staged while they decide, as before', async () => {
      let reads = 0;
      useStagedEdit(() =>
        reads++ === 0
          ? [staging, live]
          : [{ ...staging, lastModified: 1_700_000_200_000 }, live]
      );
      client.setArgv('redirects', 'remove', '/old-path');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Remove a redirect for project');
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(0);
      expect(deleted).toEqual([['/old-path']]);
      expect(client.stderr.getFullOutput()).not.toContain('while you decided');
    });
  });

  describe('hostile values', () => {
    const hostile = {
      source: '/a&calc.exe',
      destination: '/dest\u001b[2J\u001b]8;;https://evil.example\u0007spoof',
      statusCode: 308,
    };

    it('shows remote text cleaned, and names only the project and digest', async () => {
      mockGetVersions();
      mockGetRedirects({ redirects: [hostile] });
      useDelete();
      asAgent();
      client.setArgv('redirects', 'remove', '/a&calc.exe');

      expect(await redirects(client)).toEqual(2);
      expect(deleted).toEqual([]);
      const out = client.stdout.getFullOutput() + client.stderr.getFullOutput();
      expect(out).not.toContain('\u001b[2J');
      expect(out).not.toContain('\u001b]8;;');
      expect(out).not.toContain('\u0007');
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.data.target).toBe(PROJECT);
      expect(payload.next[0].command).toContain(`--confirm-name ${PROJECT}`);
      // The source is the argument as typed, quoted for the shell. No quoting
      // makes `&` safe in cmd.exe, so on Windows it's a placeholder.
      expect(payload.next[0].command).toContain(
        process.platform === 'win32' ? 'remove <VALUE>' : "'/a&calc.exe'"
      );
      expect(payload.next[0].command).not.toContain('evil.example');
    });
  });

  describe('lookup', () => {
    it('finds a redirect on a later page of the search', async () => {
      mockGetVersions();
      client.scenario.get('/v1/bulk-redirects', (req, res) => {
        expect(req.query.q).toBe('/old-path');
        const page = Number(req.query.page ?? 1);
        res.json({
          redirects:
            page === 1
              ? [{ source: '/old-path-2', destination: '/x', statusCode: 307 }]
              : [
                  {
                    source: '/old-path',
                    destination: '/new-path',
                    statusCode: 308,
                  },
                ],
          pagination: { count: 2, numPages: 2, page },
        });
      });
      useDelete();
      asAgent();
      client.setArgv(
        'redirects',
        'remove',
        '/old-path',
        '--confirm-name',
        PROJECT,
        '--effects-digest',
        digest
      );

      expect(await redirects(client)).toEqual(0);
      expect(deleted).toEqual([['/old-path']]);
    });

    it('stops before asking when a page of the search fails', async () => {
      mockGetVersions();
      client.scenario.get('/v1/bulk-redirects', (req, res) => {
        const page = Number(req.query.page ?? 1);
        if (page === 2) {
          res.status(500).json({ error: { code: 'boom', message: 'boom' } });
          return;
        }
        res.json({
          redirects: [{ source: '/other', destination: '/x', statusCode: 307 }],
          pagination: { count: 2, numPages: 2, page },
        });
      });
      useDelete();
      client.setArgv('redirects', 'remove', '/old-path');

      expect(await redirects(client)).toEqual(1);
      expect(deleted).toEqual([]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Couldn't read every redirect, so nothing was removed. Page 2 of the search failed"
      );
      expect(stderr).not.toContain('Remove a redirect');
    });
  });

  describe('errors', () => {
    it('says the redirect is not found before asking', async () => {
      mockGetVersions();
      mockGetRedirects({ redirects: [] });

      client.setArgv('redirects', 'remove', '/nonexistent');
      expect(await redirects(client)).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Redirect with source "/nonexistent" not found. Run vercel redirects list'
      );
      expect(client.stderr.getFullOutput()).not.toContain('Remove a redirect');
    });

    it('outputs error JSON when the redirect is not found in non-interactive mode', async () => {
      mockGetVersions();
      mockGetRedirects({ redirects: [] });

      client.nonInteractive = true;
      const logSpy = vi
        .spyOn(console, 'log')
        .mockImplementation(() => undefined as unknown as void);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      client.setArgv(
        'redirects',
        'remove',
        '/nonexistent',
        '--cwd=/tmp/project',
        '--non-interactive'
      );
      await expect(redirects(client)).rejects.toThrow('exit');

      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(payload.status).toBe('error');
      expect(payload.reason).toBe('redirect_not_found');
      expect(payload.message).toContain('/nonexistent');
      expect(payload.next[0].command).toContain('redirects list');
      expect(payload.next[0].command).toContain('--cwd=/tmp/project');
      expect(exitSpy).toHaveBeenCalledWith(1);

      logSpy.mockRestore();
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    it('errors when no source is given', async () => {
      client.setArgv('redirects', 'remove');
      expect(await redirects(client)).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        'Missing required argument: source'
      );
    });

    it.each([
      [['--yes']],
      [['-y']],
      [[]],
    ])('suggests the command without --yes when the source is missing, passing %j', async flags => {
      client.nonInteractive = true;
      const logSpy = vi
        .spyOn(console, 'log')
        .mockImplementation(() => undefined as unknown as void);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      client.setArgv(
        'redirects',
        'remove',
        '--cwd=/tmp/project',
        '--non-interactive',
        ...flags
      );
      await expect(redirects(client)).rejects.toThrow('exit');

      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(payload.status).toBe('action_required');
      expect(payload.reason).toBe('missing_arguments');
      expect(payload.next[0].command).toContain('redirects remove <source>');
      expect(payload.next[0].command).toContain('--cwd=/tmp/project');
      expect(payload.next[0].command).not.toMatch(/(^| )(--yes|-y)( |$)/);
      expect(exitSpy).toHaveBeenCalledWith(2);

      logSpy.mockRestore();
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });
  });
});

function mockGetVersions(options?: { hasStaging?: boolean }): void {
  client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
    const versions = [];
    if (options?.hasStaging) {
      versions.push({
        id: 'existing-staging',
        name: 'existing-staging',
        isStaging: true,
        isLive: false,
        redirectCount: 5,
        lastModified: 1_700_000_000_000,
        createdBy: 'user@example.com',
      });
    }
    res.json({ versions });
  });
}

function mockGetRedirects(options?: { redirects?: any[] }): void {
  client.scenario.get('/v1/bulk-redirects', (_req, res) => {
    res.json({
      redirects: options?.redirects ?? [
        {
          source: '/old-path',
          destination: '/new-path',
          statusCode: 308,
        },
      ],
    });
  });
}
