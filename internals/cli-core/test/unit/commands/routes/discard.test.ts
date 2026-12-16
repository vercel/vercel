import { describe, expect, it, beforeEach } from 'vitest';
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

describe('routes discard-staging', () => {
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
      const subcommand = 'discard-staging';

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

  it('should discard staging changes with --yes', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv('routes', 'discard-staging', '--yes');
    const exitCode = await routes(client);
    expect(exitCode, 'exit code for "routes discard --yes"').toEqual(0);
    await expect(client.stderr).toOutput('Success!');
  });

  it('should show what will be discarded', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv('routes', 'discard-staging', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Changes to be discarded:');
  });

  it('should warn when no staging version exists', async () => {
    useUpdateRouteVersion({
      versions: [{ id: 'live-version', isLive: true }],
    });
    useRoutesWithDiffForPublish();
    client.setArgv('routes', 'discard-staging', '--yes');
    const exitCode = await routes(client);
    expect(exitCode, 'exit code when no staging').toEqual(0);
    await expect(client.stderr).toOutput('No staged changes to discard');
  });

  it('tracks the subcommand and the approval', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv(
      'routes',
      'discard-staging',
      '--confirm-name',
      'routes-test'
    );
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:discard-staging',
        value: 'discard-staging',
      },
      { key: 'approval', value: 'destructive:approved' },
    ]);
  });

  it('should prompt for confirmation and cancel when declined', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv('routes', 'discard-staging');
    const exitCodePromise = routes(client);
    await expect(client.stderr).toOutput(
      'Discard staged routing changes for project routes-test?'
    );
    client.stdin.write('n\n');

    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code when canceled').toEqual(0);
    await expect(client.stderr).toOutput('Canceled');
  });

  it('should proceed when user confirms', async () => {
    useUpdateRouteVersion();
    useRoutesWithDiffForPublish();
    client.setArgv('routes', 'discard-staging');
    const exitCodePromise = routes(client);
    await expect(client.stderr).toOutput(
      'Discard staged routing changes for project routes-test?'
    );
    client.stdin.write('y\n');

    const exitCode = await exitCodePromise;
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Success!');
  });

  describe('approval', () => {
    const effects = [
      'Discards 6 staged changes to the routing rules of project routes-test.',
      'This cannot be undone.',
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

    // The digest the preview gives, read back from a stopped agent run.
    async function previewDigest(): Promise<string> {
      asAgent();
      client.setArgv('routes', 'discard-staging');
      expect(await routes(client)).toEqual(2);
      const digest = JSON.parse(client.stdout.getFullOutput()).data
        .effectsDigest as string;
      client.reset();
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'routes-test-project',
        name: 'routes-test',
      });
      client.cwd = setupUnitFixture('commands/routes');
      return digest;
    }

    it('discards the staging version with --confirm-name and no prompt', async () => {
      setup();
      client.setArgv(
        'routes',
        'discard-staging',
        '--confirm-name',
        'routes-test'
      );

      expect(await routes(client)).toEqual(0);
      expect(capturedBodies.updateVersion).toEqual({
        id: 'staging-version',
        action: 'discard',
      });
      expect(client.stderr.getFullOutput()).not.toContain('(y/N)');
    });

    it('asks in a terminal, says what is discarded, and exits 0 on no', async () => {
      setup();
      client.setArgv('routes', 'discard-staging');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput(
        'Discard staged routing changes for project routes-test?'
      );
      expect(client.stderr.getFullOutput()).toContain(effects[0]);
      client.stdin.write('n\n');

      expect(await exitCodePromise).toEqual(0);
      expect(capturedBodies.updateVersion).toBeUndefined();
    });

    it('keeps the JSON error a script got with --non-interactive', async () => {
      setup();
      client.nonInteractive = true;
      client.setArgv('routes', 'discard-staging', '--non-interactive');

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
      ['y', { id: 'staging-version', action: 'discard' }],
      ['n', undefined],
    ])('keeps reading a piped %s', async (answer, body) => {
      setup();
      client.stdin.isTTY = false;
      client.setArgv('routes', 'discard-staging');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput(
        'Discard staged routing changes for project routes-test? (y/N)'
      );
      client.stdin.write(`${answer}\n`);

      expect(await exitCodePromise).toEqual(0);
      expect(capturedBodies.updateVersion).toEqual(body);
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      setup();
      client.stdin.isTTY = false;
      client.setArgv('routes', 'discard-staging', '--yes');

      expect(await routes(client)).toEqual(0);
      expect(capturedBodies.updateVersion).toEqual({
        id: 'staging-version',
        action: 'discard',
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
      client.setArgv('routes', 'discard-staging', ...flags);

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
        `vercel routes discard-staging --confirm-name routes-test --effects-digest ${digest}`
      );
    });

    it('discards for an agent with --confirm-name and the digest', async () => {
      setup();
      const digest = await previewDigest();
      setup();
      asAgent();
      client.setArgv(
        'routes',
        'discard-staging',
        '--confirm-name',
        'routes-test',
        '--effects-digest',
        digest
      );

      expect(await routes(client)).toEqual(0);
      expect(capturedBodies.updateVersion).toEqual({
        id: 'staging-version',
        action: 'discard',
      });
    });

    it('discards nothing when the staged changes differ from the preview', async () => {
      setup();
      asAgent();
      client.setArgv(
        'routes',
        'discard-staging',
        '--confirm-name',
        'routes-test',
        '--effects-digest',
        effectsDigest({ versionId: 'staging-version', changes: [] })
      );

      expect(await routes(client)).toEqual(1);
      expect(capturedBodies.updateVersion).toBeUndefined();
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'effects_changed',
      });
    });

    it('discards nothing when more is staged while a person decides', async () => {
      useUpdateRouteVersion();
      let reads = 0;
      client.scenario.get('/v1/projects/:projectId/routes', (_req, res) => {
        const changed = reads++ === 0 ? 1 : 2;
        res.json({
          routes: Array.from({ length: changed }, (_, i) => ({
            id: `route-${i}`,
            name: `Route ${i}`,
            enabled: true,
            route: { src: `/r${i}`, dest: `/d${i}` },
            action: '+',
          })),
          version: null,
        });
      });
      client.setArgv('routes', 'discard-staging');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Discard staged routing changes');
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(1);
      expect(capturedBodies.updateVersion).toBeUndefined();
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toMatch(
        /Can't discard staged routing changes for project \S+\. More changes were staged while you decided\. Nothing was discarded\./
      );
      expect(stderr).toContain('To see the current staged changes, run:');
      expect(stderr).toContain('vercel routes discard-staging');
      expect(stderr).not.toContain('changed during approval');
    });

    it('discards when nothing changed while a person decided', async () => {
      setup();
      client.setArgv('routes', 'discard-staging');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Discard staged routing changes');
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(0);
      expect(capturedBodies.updateVersion).toEqual({
        id: 'staging-version',
        action: 'discard',
      });
    });

    it('discards nothing when --confirm-name names another project', async () => {
      setup();
      client.setArgv(
        'routes',
        'discard-staging',
        '--confirm-name',
        'other-project'
      );

      expect(await routes(client)).toEqual(2);
      expect(capturedBodies.updateVersion).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "other-project", not the project name "routes-test". Nothing was changed.'
      );
    });

    it('says there is nothing to discard before asking for approval', async () => {
      useUpdateRouteVersion({
        versions: [{ id: 'live-version', isLive: true }],
      });
      useRoutesWithDiffForPublish();
      asAgent();
      client.setArgv('routes', 'discard-staging');

      expect(await routes(client)).toEqual(0);
      expect(client.stdout.getFullOutput()).not.toContain(
        'confirmation_required'
      );
      await expect(client.stderr).toOutput('No staged changes to discard');
    });

    it('never puts a route name in the command it suggests', async () => {
      useUpdateRouteVersion();
      client.scenario.get('/v1/projects/:projectId/routes', (_req, res) => {
        res.json({
          routes: [
            {
              id: 'route-hostile',
              name: 'x & calc.exe \u001b[2J',
              enabled: true,
              route: { src: '/x' },
              action: '+',
            },
          ],
        });
      });
      asAgent();
      client.setArgv('routes', 'discard-staging');

      expect(await routes(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.next[0].command).not.toContain('calc.exe');
      expect(payload.data.effects).toEqual([
        'Discards 1 staged change to the routing rules of project routes-test.',
        'This cannot be undone.',
      ]);
    });
  });
});
