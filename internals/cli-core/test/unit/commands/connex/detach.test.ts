import { describe, beforeEach, expect, it } from 'vitest';
import { join } from 'path';
import { mkdirp, writeJSON } from 'fs-extra';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { defaultProject, useProject } from '../../../mocks/project';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import connect from '../../../../src/commands/connex';

const PROJECT_ID = 'prj_linked_test';
const PROJECT_NAME = 'my-app';

async function setupLinkedProject(team: { id: string }): Promise<void> {
  const cwd = setupTmpDir();
  await mkdirp(join(cwd, '.vercel'));
  await writeJSON(join(cwd, '.vercel', 'project.json'), {
    orgId: team.id,
    projectId: PROJECT_ID,
    projectName: PROJECT_NAME,
  });
  client.cwd = cwd;
}

describe('connex detach', () => {
  let team: { id: string; slug: string };

  beforeEach(() => {
    client.reset();
    useUser();
    team = useTeam('team_test');
    client.config.currentTeam = team.id;
    useProject({ ...defaultProject, id: PROJECT_ID, name: PROJECT_NAME });
  });

  it('errors when no client argument is provided', async () => {
    await setupLinkedProject(team);
    client.setArgv('connect', 'detach');

    const exitCode = await connect(client);

    expect(exitCode).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Missing connector ID or UID'
    );
  });

  describe('--json without --yes, as before 68.7.0', () => {
    let requests: string[];

    beforeEach(async () => {
      await setupLinkedProject(team);
      requests = [];
      client.scenario.get('/v1/connect/connectors/:clientId', (req, res) => {
        requests.push(req.path);
        res.json({ id: 'scl_abc123', uid: 'slack/my-bot' });
      });
    });

    it.each([
      ['attached', true],
      ['not attached', false],
    ])('fails with exit 2 before any request when %s', async (_label, attached) => {
      client.scenario.get(
        '/v1/connect/connectors/:clientId/projects/:projectId',
        (req, res) => {
          requests.push(req.path);
          if (!attached) {
            res.statusCode = 404;
            res.json({ error: { code: 'not_found' } });
            return;
          }
          res.json({
            clientId: 'scl_abc123',
            projectId: PROJECT_ID,
            environments: ['production'],
          });
        }
      );
      client.setArgv('connect', 'detach', 'scl_abc123', '--format=json');

      expect(await connect(client)).toBe(2);
      expect(requests).toEqual([]);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain(
        '--json requires --yes to skip confirmation prompts'
      );
    });

    it('still stops an agent at the approval', async () => {
      client.scenario.get(
        '/v1/connect/connectors/:clientId/projects/:projectId',
        (_req, res) => {
          res.json({
            clientId: 'scl_abc123',
            projectId: PROJECT_ID,
            environments: ['production'],
          });
        }
      );
      client.isAgent = true;
      client.setArgv('connect', 'detach', 'scl_abc123', '--json');

      expect(await connect(client)).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'confirmation_required',
      });
    });
  });

  it('errors when no project is linked and --project is not provided', async () => {
    client.cwd = setupTmpDir();
    client.setArgv('connect', 'detach', 'scl_abc123', '--yes');

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain('No linked project found');
  });

  it('errors with a friendly message when the client is not found', async () => {
    await setupLinkedProject(team);
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.statusCode = 404;
      res.json({ error: { code: 'not_found', message: 'Not Found' } });
    });

    client.setArgv('connect', 'detach', 'scl_missing', '--yes');

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain('No connector found for');
  });

  it('exits as a no-op when the project is not attached', async () => {
    await setupLinkedProject(team);
    let deleteCalled = false;

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        res.statusCode = 404;
        res.json({ error: { code: 'not_found' } });
      }
    );
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        deleteCalled = true;
        res.statusCode = 200;
        res.json({});
      }
    );

    client.setArgv('connect', 'detach', 'scl_abc123');

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(deleteCalled).toBe(false);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('not attached');
    expect(stderr).toContain('Nothing to do');
    expect(stderr).not.toContain('Continue?');
  });

  it('emits unchanged:true JSON receipt on no-op with --yes --format=json', async () => {
    await setupLinkedProject(team);

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        res.statusCode = 404;
        res.json({});
      }
    );

    client.setArgv('connect', 'detach', 'scl_abc123', '--yes', '--format=json');

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    const parsed = JSON.parse(client.stdout.getFullOutput().trim());
    expect(parsed).toEqual({
      clientId: 'scl_abc123',
      uid: 'slack/my-bot',
      projectId: PROJECT_ID,
      unchanged: true,
    });
  });

  it('detaches with --confirm-name and DELETEs the resolved scl_ id', async () => {
    await setupLinkedProject(team);
    let deletedClientId = '';
    let deletedProjectId = '';

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot', name: 'My Bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        res.json({
          clientId: 'scl_abc123',
          projectId: PROJECT_ID,
          environments: ['production', 'preview'],
        });
      }
    );
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (req, res) => {
        deletedClientId = req.params.clientId;
        deletedProjectId = req.params.projectId;
        res.statusCode = 200;
        res.json({});
      }
    );

    client.setArgv(
      'connect',
      'detach',
      'slack/my-bot',
      '--confirm-name',
      PROJECT_NAME
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(deletedClientId).toBe('scl_abc123');
    expect(deletedProjectId).toBe(PROJECT_ID);
    expect(client.stderr.getFullOutput()).toContain('Detached connector');
  });

  it('shows the prompt with current environments and proceeds on confirm', async () => {
    await setupLinkedProject(team);
    let deleteCalled = false;

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        res.json({
          clientId: 'scl_abc123',
          projectId: PROJECT_ID,
          environments: ['production'],
        });
      }
    );
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        deleteCalled = true;
        res.statusCode = 200;
        res.json({});
      }
    );

    client.setArgv('connect', 'detach', 'scl_abc123');

    const exitCodePromise = connect(client);

    await expect(client.stderr).toOutput(
      'Remove connector from project my-app?'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Detaches connector slack/my-bot from project my-app (production).'
    );
    client.stdin.write('y\n');

    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(deleteCalled).toBe(true);
  });

  it('cancels cleanly when the user declines the prompt', async () => {
    await setupLinkedProject(team);
    let deleteCalled = false;

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        res.json({
          clientId: 'scl_abc123',
          projectId: PROJECT_ID,
          environments: ['production'],
        });
      }
    );
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        deleteCalled = true;
        res.statusCode = 200;
        res.json({});
      }
    );

    client.setArgv('connect', 'detach', 'scl_abc123');

    const exitCodePromise = connect(client);

    await expect(client.stderr).toOutput(
      'Remove connector from project my-app?'
    );
    client.stdin.write('n\n');

    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(deleteCalled).toBe(false);
    expect(client.stderr.getFullOutput()).toContain('Canceled');
  });

  it('needs approval when stdin is not a TTY, with exit 1 as before', async () => {
    await setupLinkedProject(team);
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        res.json({
          clientId: 'scl_abc123',
          projectId: PROJECT_ID,
          environments: ['production'],
        });
      }
    );

    client.setArgv('connect', 'detach', 'scl_abc123');
    (client.stdin as unknown as { isTTY: boolean }).isTTY = false;

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      "Can't remove connector from project my-app without approval."
    );
    expect(stderr).toContain(
      'vercel connect detach scl_abc123 --confirm-name my-app'
    );
  });

  it('emits a JSON receipt on --confirm-name --format=json', async () => {
    await setupLinkedProject(team);
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        res.json({
          clientId: 'scl_abc123',
          projectId: PROJECT_ID,
          environments: ['production'],
        });
      }
    );
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        res.statusCode = 200;
        res.json({});
      }
    );

    client.setArgv(
      'connect',
      'detach',
      'slack/my-bot',
      '--confirm-name',
      PROJECT_NAME,
      '--format=json'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    const parsed = JSON.parse(client.stdout.getFullOutput().trim());
    expect(parsed).toEqual({
      clientId: 'scl_abc123',
      uid: 'slack/my-bot',
      projectId: PROJECT_ID,
      detached: true,
    });
  });

  it('surfaces a friendly error on 403 from the DELETE endpoint', async () => {
    await setupLinkedProject(team);
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        res.json({
          clientId: 'scl_abc123',
          projectId: PROJECT_ID,
          environments: ['production'],
        });
      }
    );
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/projects/:projectId',
      (_req, res) => {
        res.statusCode = 403;
        res.json({ error: { code: 'forbidden', message: 'Forbidden' } });
      }
    );

    client.setArgv(
      'connect',
      'detach',
      'scl_abc123',
      '--confirm-name',
      PROJECT_NAME
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      "don't have permission to detach"
    );
  });

  describe('approval', () => {
    let detached: string[];

    async function useAttachment(uid = 'slack/my-bot') {
      await setupLinkedProject(team);
      detached = [];
      client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
        res.json({ id: 'scl_abc123', uid });
      });
      client.scenario.get(
        '/v1/connect/connectors/:clientId/projects/:projectId',
        (_req, res) => {
          res.json({
            clientId: 'scl_abc123',
            projectId: PROJECT_ID,
            environments: ['production'],
          });
        }
      );
      client.scenario.delete(
        '/v1/connect/connectors/:clientId/projects/:projectId',
        (req, res) => {
          detached.push(req.params.projectId);
          res.statusCode = 200;
          res.json({});
        }
      );
    }

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      await useAttachment();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('connect', 'detach', 'scl_abc123', ...flags);

      expect(await connect(client)).toBe(2);
      expect(detached).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'remove',
          noun: 'connector from project',
          target: PROJECT_NAME,
          effects: [
            'Detaches connector slack/my-bot from project my-app (production).',
          ],
        },
        next: [
          {
            command: 'vercel connect detach scl_abc123 --confirm-name my-app',
          },
        ],
      });
    });

    it('names a connector chosen by UID by its ID in the suggested command', async () => {
      const uid = 'x & calc.exe';
      await useAttachment(uid);
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('connect', 'detach', uid);

      expect(await connect(client)).toBe(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.next[0].command).toBe(
        'vercel connect detach scl_abc123 --confirm-name my-app'
      );
      expect(payload.next[0].command).not.toContain('calc.exe');
    });

    it('detaches for an agent with --confirm-name', async () => {
      await useAttachment();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'connect',
        'detach',
        'scl_abc123',
        '--confirm-name',
        PROJECT_NAME
      );

      expect(await connect(client)).toBe(0);
      expect(detached).toEqual([PROJECT_ID]);
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      await useAttachment();
      client.stdin.isTTY = false;
      client.setArgv('connect', 'detach', 'scl_abc123', '--yes');

      expect(await connect(client)).toBe(0);
      expect(detached).toEqual([PROJECT_ID]);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name my-app.'
      );
    });

    it('detaches nothing when --confirm-name names another project', async () => {
      await useAttachment();
      client.setArgv(
        'connect',
        'detach',
        'scl_abc123',
        '--confirm-name',
        'other-app'
      );

      expect(await connect(client)).toBe(2);
      expect(detached).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "other-app", not the connector from project name "my-app". Nothing was changed.'
      );
    });

    it('detaches nothing with --json and an empty --confirm-name', async () => {
      await useAttachment();
      client.setArgv(
        'connect',
        'detach',
        'scl_abc123',
        '--json',
        '--confirm-name',
        ''
      );

      expect(await connect(client)).toBe(2);
      expect(detached).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'invalid_arguments',
        message: expect.stringContaining(
          '--confirm-name is "", not the connector from project name "my-app".'
        ),
      });
      expect(client.stderr.getFullOutput()).not.toContain(
        '--json requires --yes'
      );
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      await useAttachment();
      client.setArgv(
        'connect',
        'detach',
        'scl_abc123',
        '--confirm-name',
        PROJECT_NAME
      );

      expect(await connect(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:detach', value: 'detach' },
        { key: 'argument:client', value: '[REDACTED]' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });
});
