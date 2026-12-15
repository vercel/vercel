import { describe, expect, it, beforeEach, vi } from 'vitest';
import { effectsDigest } from '../../../../src/util/approval';
import { client } from '../../../mocks/client';
import routes from '../../../../src/commands/routes';
import { useUser } from '../../../mocks/user';
import {
  capturedBodies,
  useUpdateRouteVersion,
  useRoutesWithDiffForPublish,
} from '../../../mocks/routes';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

describe('routes restore', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'routes-test-project',
      name: 'routes-test',
    });
    const cwd = setupUnitFixture('commands/routes');
    client.cwd = cwd;
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'routes';
      const subcommand = 'restore';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = routes(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  it('should require version-id argument', async () => {
    useUpdateRouteVersion();
    client.setArgv('routes', 'restore');
    const exitCode = await routes(client);
    expect(exitCode, 'exit code for missing argument').toEqual(2);
    await expect(client.stderr).toOutput(
      'Missing required argument: version-id'
    );
  });

  it('should restore previous version with --yes', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv('routes', 'restore', 'previous-version', '--yes');
    const exitCode = await routes(client);
    expect(exitCode, 'exit code for "routes restore --yes"').toEqual(0);
    await expect(client.stderr).toOutput('Success!');
  });

  it('should show diff before restoring', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv('routes', 'restore', 'previous-version', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Changes to be restored:');
  });

  it('should error when version not found', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv('routes', 'restore', 'nonexistent-version', '--yes');
    const exitCode = await routes(client);
    expect(exitCode, 'exit code for nonexistent version').toEqual(2);
    await expect(client.stderr).toOutput('"nonexistent-version" not found');
  });

  it('should error when version is already live', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv('routes', 'restore', 'live-version', '--yes');
    const exitCode = await routes(client);
    expect(exitCode, 'exit code for live version').toEqual(2);
    await expect(client.stderr).toOutput('is currently live');
  });

  it('should error when version is staging', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv('routes', 'restore', 'staging-version', '--yes');
    const exitCode = await routes(client);
    expect(exitCode, 'exit code for staging version').toEqual(2);
    await expect(client.stderr).toOutput('is staged');
  });

  it('tracks the subcommand and the approval', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv(
      'routes',
      'restore',
      'previous-version',
      '--confirm-name',
      'routes-test'
    );
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:restore',
        value: 'restore',
      },
      { key: 'approval', value: 'destructive:approved' },
    ]);
  });

  it('should prompt for confirmation and cancel when declined', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv('routes', 'restore', 'previous-version');
    const exitCodePromise = routes(client);
    await expect(client.stderr).toOutput(
      'Restore routing version previous-version for project routes-test?'
    );
    client.stdin.write('n\n');

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code when canceled').toEqual(0);
    await expect(client.stderr).toOutput('Canceled');
  });

  it('should proceed when user confirms', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv('routes', 'restore', 'previous-version');
    const exitCodePromise = routes(client);
    await expect(client.stderr).toOutput(
      'Restore routing version previous-version for project routes-test?'
    );
    client.stdin.write('y\n');

    const exitCode = await exitCodePromise;
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Success!');
  });

  it('should accept partial version IDs', async () => {
    useUpdateRouteVersion({
      versions: [
        { id: 'abc12345-6789-abcd-ef00-111111111111', isLive: true },
        { id: 'def12345-6789-abcd-ef00-222222222222', isStaging: false },
      ],
    });
    useRoutesWithDiffForPublish();
    // Use partial ID matching the truncated display (12 chars)
    client.setArgv('routes', 'restore', 'def12345-678', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Success!');
  });

  it('should error when partial ID matches multiple versions', async () => {
    useUpdateRouteVersion({
      versions: [
        { id: 'abc12345-6789-abcd-ef00-111111111111', isLive: true },
        { id: 'abc12345-6789-abcd-ef00-222222222222', isStaging: false },
        { id: 'abc12345-6789-abcd-ef00-333333333333', isStaging: false },
      ],
    });
    useRoutesWithDiffForPublish();
    // Partial ID matches multiple versions
    client.setArgv('routes', 'restore', 'abc12345', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput('Multiple versions match');
  });

  describe('approval', () => {
    const effects = [
      'Replaces the live routing rules of project routes-test with version previous-version, immediately.',
      'Makes 6 changes to the live routing rules.',
    ];

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
      (client.stdin as any).isTTY = false;
    }

    function setup() {
      useUpdateRouteVersion();
      useRoutesWithDiffForPublish();
    }

    it('restores the version with --confirm-name and no prompt', async () => {
      setup();
      client.setArgv(
        'routes',
        'restore',
        'previous-version',
        '--confirm-name',
        'routes-test'
      );

      expect(await routes(client)).toEqual(0);
      expect(capturedBodies.updateVersion).toEqual({
        id: 'previous-version',
        action: 'restore',
      });
      expect(client.stderr.getFullOutput()).not.toContain('(y/N)');
    });

    it('asks in a terminal, says what changes, and exits 0 on no', async () => {
      setup();
      client.setArgv('routes', 'restore', 'previous-version');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput(
        'Restore routing version previous-version for project routes-test?'
      );
      expect(client.stderr.getFullOutput()).toContain(effects[0]);
      client.stdin.write('n\n');

      expect(await exitCodePromise).toEqual(0);
      expect(capturedBodies.updateVersion).toBeUndefined();
    });

    it('keeps the JSON error a script got with --non-interactive', async () => {
      setup();
      client.nonInteractive = true;
      client.setArgv(
        'routes',
        'restore',
        'previous-version',
        '--non-interactive'
      );

      expect(await routes(client)).toEqual(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
      });
      expect(payload.next[0].command).toContain('--confirm-name routes-test');
      expect(payload.next[0].command).not.toContain('--yes');
      expect(capturedBodies.updateVersion).toBeUndefined();
    });

    it.each([
      ['y', { id: 'previous-version', action: 'restore' }],
      ['n', undefined],
    ])('keeps reading a piped %s', async (answer, body) => {
      setup();
      client.stdin.isTTY = false;
      client.setArgv('routes', 'restore', 'previous-version');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput(
        'Restore routing version previous-version for project routes-test? (y/N)'
      );
      client.stdin.write(`${answer}\n`);

      expect(await exitCodePromise).toEqual(0);
      expect(capturedBodies.updateVersion).toEqual(body);
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      setup();
      client.stdin.isTTY = false;
      client.setArgv('routes', 'restore', 'previous-version', '--yes');

      expect(await routes(client)).toEqual(0);
      expect(capturedBodies.updateVersion).toEqual({
        id: 'previous-version',
        action: 'restore',
      });
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name routes-test.'
      );
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      setup();
      asAgent();
      client.setArgv('routes', 'restore', 'previous-version', ...flags);

      expect(await routes(client)).toEqual(2);
      expect(capturedBodies.updateVersion).toBeUndefined();
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'change',
          noun: 'project',
          target: 'routes-test',
          effects,
        },
      });
      const digest = payload.data.effectsDigest;
      expect(digest).toMatch(/^[0-9a-f]{16}$/);
      expect(payload.next[0].command).toBe(
        `vercel routes restore previous-version --confirm-name routes-test --effects-digest ${digest}`
      );
    });

    it('restores for an agent with --confirm-name and the digest', async () => {
      setup();
      asAgent();
      client.setArgv('routes', 'restore', 'previous-version');
      expect(await routes(client)).toEqual(2);
      const digest = JSON.parse(client.stdout.getFullOutput()).data
        .effectsDigest as string;

      client.setArgv(
        'routes',
        'restore',
        'previous-version',
        '--confirm-name',
        'routes-test',
        '--effects-digest',
        digest
      );
      expect(await routes(client)).toEqual(0);
      expect(capturedBodies.updateVersion).toEqual({
        id: 'previous-version',
        action: 'restore',
      });
    });

    it('restores nothing when the changes differ from the preview', async () => {
      setup();
      asAgent();
      client.setArgv(
        'routes',
        'restore',
        'previous-version',
        '--confirm-name',
        'routes-test',
        '--effects-digest',
        effectsDigest({ versionId: 'previous-version', changes: [] })
      );

      expect(await routes(client)).toEqual(1);
      expect(capturedBodies.updateVersion).toBeUndefined();
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'effects_changed',
      });
    });

    it('restores nothing when --confirm-name names another project', async () => {
      setup();
      client.setArgv(
        'routes',
        'restore',
        'previous-version',
        '--confirm-name',
        'other-project'
      );

      expect(await routes(client)).toEqual(2);
      expect(capturedBodies.updateVersion).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "other-project", not the project name "routes-test". Nothing was changed.'
      );
    });

    it('says a version is missing before asking for approval', async () => {
      setup();
      asAgent();
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);
      client.setArgv('routes', 'restore', 'nonexistent-version');

      await expect(routes(client)).rejects.toThrow('exit');
      expect(exitSpy).toHaveBeenCalledWith(2);
      expect(JSON.parse(client.stdout.getFullOutput()).reason).toBe(
        'invalid_arguments'
      );
      expect(capturedBodies.updateVersion).toBeUndefined();
      exitSpy.mockRestore();
    });

    it('refuses a version whose ID is not safe to put in a command', async () => {
      useUpdateRouteVersion({
        versions: [
          { id: 'live-version', isLive: true },
          { id: 'old&calc.exe', isStaging: false },
        ],
      });
      useRoutesWithDiffForPublish();
      client.setArgv('routes', 'restore', 'old');

      expect(await routes(client)).toEqual(1);
      expect(capturedBodies.updateVersion).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        'A selected routing version has an unsafe ID and cannot be restored.'
      );
    });

    it('refuses a version with an unsafe ID for an agent too', async () => {
      useUpdateRouteVersion({
        versions: [
          { id: 'live-version', isLive: true },
          { id: 'old&calc.exe', isStaging: false },
        ],
      });
      useRoutesWithDiffForPublish();
      asAgent();
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);
      client.setArgv('routes', 'restore', 'old');

      await expect(routes(client)).rejects.toThrow('exit');
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_request',
        message:
          'A selected routing version has an unsafe ID and cannot be restored.',
      });
      expect(capturedBodies.updateVersion).toBeUndefined();
      exitSpy.mockRestore();
    });

    // Versions where `live` is the live one, served ahead of the mock's own.
    function useVersions(live: () => string) {
      client.scenario.get(
        '/v1/projects/:projectId/routes/versions',
        (_req, res) => {
          res.json({
            versions: [
              { id: live(), lastModified: 1, isLive: true, ruleCount: 3 },
              { id: 'previous-version', lastModified: 0, ruleCount: 2 },
            ],
          });
        }
      );
    }

    it('restores nothing for an agent when a publish changed the live version', async () => {
      let live = 'live-version';
      useVersions(() => live);
      setup();
      asAgent();
      client.setArgv('routes', 'restore', 'previous-version');
      expect(await routes(client)).toEqual(2);
      const digest = JSON.parse(client.stdout.getFullOutput()).data
        .effectsDigest as string;

      // Someone publishes: the diff is the same, but the live version isn't.
      live = 'live-version-2';
      const before = client.stdout.getFullOutput().length;
      client.setArgv(
        'routes',
        'restore',
        'previous-version',
        '--confirm-name',
        'routes-test',
        '--effects-digest',
        digest
      );

      expect(await routes(client)).toEqual(1);
      expect(capturedBodies.updateVersion).toBeUndefined();
      expect(
        JSON.parse(client.stdout.getFullOutput().slice(before))
      ).toMatchObject({ reason: 'effects_changed' });
    });

    it('restores nothing when a publish lands while a person decides', async () => {
      let reads = 0;
      useVersions(() => (reads++ === 0 ? 'live-version' : 'live-version-2'));
      setup();
      client.setArgv('routes', 'restore', 'previous-version');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Restore routing version');
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(1);
      expect(capturedBodies.updateVersion).toBeUndefined();
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toMatch(
        /Can't restore routing version \S+ for project \S+\. The live routing rules changed while you decided\. Nothing was restored\./
      );
      expect(stderr).toContain('To see the changes again, run:');
      expect(stderr).toMatch(/vercel routes restore \S+/);
      expect(stderr).not.toContain('changed during approval');
    });

    it('restores when nothing changed while a person decided', async () => {
      useVersions(() => 'live-version');
      setup();
      client.setArgv('routes', 'restore', 'previous-version');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Restore routing version');
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(0);
      expect(capturedBodies.updateVersion).toEqual({
        id: 'previous-version',
        action: 'restore',
      });
    });
  });
});
