import { describe, expect, it, beforeEach, vi } from 'vitest';
import { client } from '../../../mocks/client';
import redirects from '../../../../src/commands/redirects';
import { effectsDigest } from '../../../../src/util/approval';
import { useUser } from '../../../mocks/user';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

const PROJECT = 'redirects-test';
const LIVE = { id: 'version-live', lastModified: 1_700_000_000_000 };
const DIFF = [
  { source: '/test', destination: '/new-test', statusCode: 301, action: '+' },
];

describe('redirects restore', () => {
  let restored: string[];

  beforeEach(() => {
    restored = [];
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
  });

  function useRestore() {
    client.scenario.post('/v1/bulk-redirects/versions', (req, res) => {
      restored.push(req.body.id);
      res.json({ version: { id: 'version-2', name: 'version-2' } });
    });
  }

  function setup() {
    mockGetVersions();
    mockGetRedirects();
    useRestore();
  }

  function asAgent() {
    client.isAgent = true;
    client.nonInteractive = true;
    (client.stdin as any).isTTY = false;
  }

  const effects = [
    'Makes version version-2 the live redirects of project redirects-test, immediately.',
    'Makes 1 change to the live redirects.',
  ];
  const digest = effectsDigest({
    versionId: 'version-2',
    live: LIVE,
    changes: DIFF,
  });

  describe('a diff on several pages', () => {
    const pagedDigest = (page2 = PAGE_2) =>
      effectsDigest({
        versionId: 'version-2',
        live: LIVE,
        changes: [...PAGE_1, ...page2],
      });

    it('counts every change and digests every page', async () => {
      mockGetVersions();
      const seen = mockPagedDiff(() => PAGE_2);
      useRestore();
      asAgent();
      client.setArgv('redirects', 'restore', 'version-2');

      expect(await redirects(client)).toEqual(2);
      expect(restored).toEqual([]);
      expect(seen.pages).toEqual(['1', '2']);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.data.effects).toContain(
        'Makes 300 changes to the live redirects.'
      );
      expect(payload.data.effectsDigest).toBe(pagedDigest());
    });

    it('restores nothing when a change on page 2 differs from the approval', async () => {
      mockGetVersions();
      mockPagedDiff(() => [
        { ...PAGE_2[0], destination: '/changed' },
        ...PAGE_2.slice(1),
      ]);
      useRestore();
      asAgent();
      client.setArgv(
        'redirects',
        'restore',
        'version-2',
        '--confirm-name',
        PROJECT,
        '--effects-digest',
        pagedDigest()
      );

      expect(await redirects(client)).toEqual(1);
      expect(restored).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'effects_changed',
      });
    });

    it('stops before asking when page 2 fails, and restores nothing', async () => {
      mockGetVersions();
      mockPagedDiff(() => 'fail');
      useRestore();
      asAgent();
      client.setArgv('redirects', 'restore', 'version-2');
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      await expect(redirects(client)).rejects.toThrow('exit');
      expect(exitSpy).toHaveBeenCalledWith(1);
      exitSpy.mockRestore();
      expect(restored).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.reason).not.toBe('confirmation_required');
      expect(payload.message).toContain(
        "Couldn't read every change, so nothing was restored."
      );
    });
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      client.setArgv('redirects', 'restore', '--help');
      await expect(redirects(client)).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'redirects:restore' },
      ]);
    });
  });

  describe('a person at a terminal', () => {
    it('shows the changes and restores on yes', async () => {
      setup();
      client.setArgv('redirects', 'restore', 'version-2');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Changes to be restored:');
      await expect(client.stderr).toOutput('/test → /new-test (301)');
      await expect(client.stderr).toOutput(
        'Restore redirects version version-2 for project redirects-test?'
      );
      expect(client.stderr.getFullOutput()).toContain(effects[0]);
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput('Version version-2 restored');
      expect(await exitCodePromise).toEqual(0);
      expect(restored).toEqual(['version-2']);
    });

    it('restores nothing and exits 0 when they answer no', async () => {
      setup();
      client.setArgv('redirects', 'restore', 'version-2');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Restore redirects version');
      client.stdin.write('n\n');

      expect(await exitCodePromise).toEqual(0);
      expect(restored).toEqual([]);
    });

    it('keeps --yes working, with a deprecation warning', async () => {
      setup();
      client.setArgv('redirects', 'restore', 'version-2', '--yes');

      expect(await redirects(client)).toEqual(0);
      expect(restored).toEqual(['version-2']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name redirects-test.'
      );
    });

    it('restores for a person even if the live redirects change while they decide, as before', async () => {
      let reads = 0;
      client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
        const live = { ...LIVE, lastModified: LIVE.lastModified + reads++ };
        res.json({ versions: versions(live) });
      });
      mockGetRedirects();
      useRestore();
      client.setArgv('redirects', 'restore', 'version-2');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Restore redirects version');
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(0);
      expect(restored).toEqual(['version-2']);
      expect(client.stderr.getFullOutput()).not.toContain('while you decided');
    });

    it.each([
      ['y', ['version-2']],
      ['n', []],
    ])('keeps reading a piped %s', async (answer, expected) => {
      setup();
      client.stdin.isTTY = false;
      client.setArgv('redirects', 'restore', 'version-2');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput(
        'Restore redirects version version-2 for project redirects-test? (y/N)'
      );
      client.stdin.write(`${answer}\n`);

      expect(await exitCodePromise).toEqual(0);
      expect(restored).toEqual(expected);
    });
  });

  describe('approval', () => {
    it('keeps the action_required JSON a script got with --non-interactive, with exit 1', async () => {
      setup();
      client.nonInteractive = true;
      client.setArgv('redirects', 'restore', 'version-2', '--non-interactive');

      expect(await redirects(client)).toEqual(1);
      expect(restored).toEqual([]);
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

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      setup();
      asAgent();
      client.setArgv('redirects', 'restore', 'version-2', ...flags);

      expect(await redirects(client)).toEqual(2);
      expect(restored).toEqual([]);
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
        `vercel redirects restore version-2 --confirm-name ${PROJECT} --effects-digest ${digest}`
      );
    });

    it('restores for an agent with --confirm-name and the digest', async () => {
      setup();
      asAgent();
      client.setArgv(
        'redirects',
        'restore',
        'version-2',
        '--confirm-name',
        PROJECT,
        '--effects-digest',
        digest
      );

      expect(await redirects(client)).toEqual(0);
      expect(restored).toEqual(['version-2']);
    });

    it('restores nothing for an agent when the live version moved since the preview', async () => {
      setup();
      asAgent();
      client.setArgv(
        'redirects',
        'restore',
        'version-2',
        '--confirm-name',
        PROJECT,
        '--effects-digest',
        effectsDigest({
          versionId: 'version-2',
          live: { id: 'version-older', lastModified: 1 },
          changes: DIFF,
        })
      );

      expect(await redirects(client)).toEqual(1);
      expect(restored).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'effects_changed',
      });
    });

    it('restores nothing when --confirm-name names another project', async () => {
      setup();
      client.setArgv(
        'redirects',
        'restore',
        'version-2',
        '--confirm-name',
        'other'
      );

      expect(await redirects(client)).toEqual(2);
      expect(restored).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "other", not the project name "redirects-test". Nothing was changed.'
      );
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      setup();
      client.setArgv(
        'redirects',
        'restore',
        'version-2',
        '--confirm-name',
        PROJECT
      );

      expect(await redirects(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:restore', value: 'restore' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });

    it('tracks --yes', async () => {
      setup();
      client.setArgv('redirects', 'restore', 'version-2', '--yes');

      expect(await redirects(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:restore', value: 'restore' },
        { key: 'flag:yes', value: 'TRUE' },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });
  });

  describe('lookup', () => {
    it('picks the version whose ID matches over one whose name does', async () => {
      client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
        res.json({
          versions: [
            { ...LIVE, isLive: true },
            { id: 'version-x', name: 'version-2', lastModified: 2 },
            { id: 'version-2', name: 'other', lastModified: 3 },
          ],
        });
      });
      mockGetRedirects();
      useRestore();
      client.setArgv('redirects', 'restore', 'version-2', '--yes');

      expect(await redirects(client)).toEqual(0);
      expect(restored).toEqual(['version-2']);
    });

    it('refuses an agent a version whose ID is not safe for a command', async () => {
      client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
        res.json({
          versions: [
            { ...LIVE, isLive: true },
            { id: 'v&calc.exe', name: 'old', lastModified: 2 },
          ],
        });
      });
      mockGetRedirects();
      useRestore();
      asAgent();
      client.setArgv('redirects', 'restore', 'old');
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      await expect(redirects(client)).rejects.toThrow('exit');
      expect(exitSpy).toHaveBeenCalledWith(1);
      exitSpy.mockRestore();
      expect(restored).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput()).message).toBe(
        'The selected redirects version has an unsafe ID and cannot be restored.'
      );
    });

    it('restores a version with an unusual ID for a person with --yes, as before', async () => {
      client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
        res.json({
          versions: [
            { ...LIVE, isLive: true },
            { id: 'v&calc.exe', name: 'old', lastModified: 2 },
          ],
        });
      });
      mockGetRedirects();
      useRestore();
      client.setArgv('redirects', 'restore', 'old', '--yes');

      expect(await redirects(client)).toEqual(0);
      expect(restored).toEqual(['v&calc.exe']);
      expect(client.stderr.getFullOutput()).not.toContain('unsafe ID');
    });

    it('shows remote text in the diff cleaned', async () => {
      mockGetVersions();
      mockGetRedirects({
        redirects: [
          {
            source: '/a&calc.exe',
            destination: '/d\u001b[2J\u001b]8;;https://evil.example\u0007x',
            statusCode: 301,
            action: '+',
          },
        ],
      });
      useRestore();
      asAgent();
      client.setArgv('redirects', 'restore', 'version-2');

      expect(await redirects(client)).toEqual(2);
      const out = client.stdout.getFullOutput() + client.stderr.getFullOutput();
      expect(out).not.toContain('\u001b[2J');
      expect(out).not.toContain('\u001b]8;;');
      expect(out).not.toContain('\u0007');
      expect(
        JSON.parse(client.stdout.getFullOutput()).next[0].command
      ).not.toContain('calc.exe');
    });
  });

  describe('changes', () => {
    it('shows each change', async () => {
      mockGetVersions();
      mockGetRedirects({
        redirects: [
          {
            source: '/old1',
            destination: '/new1',
            statusCode: 301,
            action: '+',
          },
          {
            source: '/old2',
            destination: '/new2',
            statusCode: 302,
            action: '-',
          },
        ],
      });
      useRestore();
      client.setArgv('redirects', 'restore', 'version-2', '--yes');

      expect(await redirects(client)).toEqual(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('/old1 → /new1');
      expect(stderr).toContain('/old2 → /new2');
    });

    it('says when nothing changes', async () => {
      mockGetVersions();
      mockGetRedirects({ redirects: [] });
      useRestore();
      client.setArgv('redirects', 'restore', 'version-2', '--yes');

      expect(await redirects(client)).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        'No changes detected from current production version'
      );
    });
  });

  describe('errors', () => {
    it('errors when the version is not found', async () => {
      client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
        res.json({ versions: [] });
      });

      client.setArgv('redirects', 'restore', 'nonexistent');
      expect(await redirects(client)).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Version with ID or name "nonexistent" not found'
      );
    });

    it('errors when the version is live', async () => {
      mockGetVersions();
      client.setArgv('redirects', 'restore', 'version-live');
      expect(await redirects(client)).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Version version-live is currently live'
      );
    });

    it('errors when the version is staging', async () => {
      client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
        res.json({
          versions: [
            {
              id: 'version-1',
              name: 'version-1',
              isStaging: true,
              lastModified: 1,
            },
          ],
        });
      });
      client.setArgv('redirects', 'restore', 'version-1');
      expect(await redirects(client)).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Version version-1 is staged. You can only restore previous versions.'
      );
    });

    it('errors when no version-id is given', async () => {
      client.setArgv('redirects', 'restore');
      expect(await redirects(client)).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        'Missing required argument: version-id'
      );
    });

    it.each([
      [['--yes']],
      [[]],
    ])('suggests list-versions and restore without --yes when version-id is missing, passing %j', async flags => {
      client.nonInteractive = true;
      const logSpy = vi
        .spyOn(console, 'log')
        .mockImplementation(() => undefined as unknown as void);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      client.setArgv(
        'redirects',
        'restore',
        '--cwd=/tmp/project',
        '--non-interactive',
        ...flags
      );
      await expect(redirects(client)).rejects.toThrow('exit');

      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(payload.reason).toBe('missing_arguments');
      const commands = payload.next.map((n: { command: string }) => n.command);
      expect(commands.some((c: string) => c.includes('list-versions'))).toBe(
        true
      );
      expect(
        commands.some((c: string) => c.includes('restore <version-id>'))
      ).toBe(true);
      for (const command of commands) {
        expect(command).not.toMatch(/(^| )(--yes|-y)( |$)/);
      }

      logSpy.mockRestore();
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });
  });
});

function versions(live = LIVE) {
  return [
    { ...live, name: 'version-live', isLive: true, isStaging: false },
    {
      id: 'version-2',
      name: 'version-2',
      isLive: false,
      isStaging: false,
      redirectCount: 3,
      lastModified: 1_600_000_000_000,
    },
  ];
}

/** A diff served across two pages, the way `diff=only` pages it. */
function mockPagedDiff(
  page2: () => any[] | 'fail',
  { diffCount = 300 }: { diffCount?: number } = {}
): { pages: unknown[] } {
  const seen = { pages: [] as unknown[] };
  client.scenario.get('/v1/bulk-redirects', (req, res) => {
    seen.pages.push(req.query.page);
    expect(req.query.diff).toBe('only');
    const page = Number(req.query.page ?? 1);
    if (page === 1) {
      res.json({
        redirects: PAGE_1,
        pagination: { page: 1, per_page: 250, numPages: 2 },
        diffCount,
      });
      return;
    }
    const items = page2();
    if (items === 'fail') {
      res.status(500).json({ error: { code: 'internal', message: 'boom' } });
      return;
    }
    res.json({
      redirects: items,
      pagination: { page: 2, per_page: 250, numPages: 2 },
      diffCount,
    });
  });
  return seen;
}

const PAGE_1 = Array.from({ length: 250 }, (_, i) => ({
  source: `/a${i}`,
  destination: '/b',
  statusCode: 308,
  action: '+',
}));
const PAGE_2 = Array.from({ length: 50 }, (_, i) => ({
  source: `/c${i}`,
  destination: '/d',
  statusCode: 308,
  action: '~',
}));

function mockGetVersions(): void {
  client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
    res.json({ versions: versions() });
  });
}

function mockGetRedirects(options?: { redirects?: any[] }): void {
  client.scenario.get('/v1/bulk-redirects', (req, res) => {
    const isDiff = req.query.diff === 'true' || req.query.diff === 'only';
    res.json({ redirects: options?.redirects ?? (isDiff ? DIFF : []) });
  });
}
