import { describe, beforeEach, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import connect from '../../../../src/commands/connex';
import { effectsDigest } from '../../../../src/util/approval';

describe('connex remove', () => {
  let team: { id: string; slug: string };

  beforeEach(() => {
    client.reset();
    useUser();
    team = useTeam();
    client.config.currentTeam = team.id;
  });

  it('should error when no client argument is provided', async () => {
    client.setArgv('connect', 'delete');

    const exitCode = await connect(client);

    expect(exitCode).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Missing connector ID or UID'
    );
  });

  it('should error with a friendly message when the client is not found', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.statusCode = 404;
      res.json({ error: { code: 'not_found', message: 'Not Found' } });
    });

    client.setArgv(
      'connect',
      'delete',
      'scl_missing',
      '--confirm-name',
      'scl_missing'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain('No connector found for');
  });

  it('should delete a client with no connected projects with --confirm-name', async () => {
    let deleteCalled = false;

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot', name: 'My Bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects',
      (_req, res) => {
        res.json({ projects: [] });
      }
    );
    client.scenario.delete('/v1/connect/connectors/:clientId', (req, res) => {
      deleteCalled = true;
      expect(req.params.clientId).toBe('scl_abc123');
      res.statusCode = 200;
      res.end();
    });

    client.setArgv(
      'connect',
      'delete',
      'slack/my-bot',
      '--confirm-name',
      'scl_abc123'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(deleteCalled).toBe(true);
    expect(client.stderr.getFullOutput()).toContain('successfully deleted');
  });

  it('should refuse to delete when projects are connected and --disconnect-all is not set', async () => {
    let deleteCalled = false;

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot', name: 'My Bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects',
      (_req, res) => {
        res.json({
          projects: [
            { clientId: 'scl_abc123', projectId: 'prj_1' },
            { clientId: 'scl_abc123', projectId: 'prj_2' },
          ],
        });
      }
    );
    client.scenario.delete('/v1/connect/connectors/:clientId', (_req, res) => {
      deleteCalled = true;
      res.statusCode = 200;
      res.end();
    });

    client.setArgv('connect', 'delete', 'slack/my-bot', '--yes');

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(deleteCalled).toBe(false);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('2 connected projects');
    expect(stderr).toContain('--disconnect-all');
  });

  it('should delete with --disconnect-all + --yes when projects are connected (backend cascades)', async () => {
    let deleteCalled = false;

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot', name: 'My Bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects',
      (_req, res) => {
        res.json({
          projects: [{ clientId: 'scl_abc123', projectId: 'prj_1' }],
        });
      }
    );
    client.scenario.delete('/v1/connect/connectors/:clientId', (_req, res) => {
      deleteCalled = true;
      res.statusCode = 200;
      res.end();
    });

    client.setArgv(
      'connect',
      'delete',
      'slack/my-bot',
      '--disconnect-all',
      '--confirm-name',
      'scl_abc123'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(deleteCalled).toBe(true);
    expect(client.stderr.getFullOutput()).toContain('successfully deleted');
  });

  it('needs approval when stdin is not a TTY, with exit 1 as before', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects',
      (_req, res) => {
        res.json({ projects: [] });
      }
    );

    client.setArgv('connect', 'delete', 'scl_abc123');
    (client.stdin as unknown as { isTTY: boolean }).isTTY = false;

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      "Can't delete connector scl_abc123 without approval."
    );
    expect(stderr).toContain(
      'vercel connect delete scl_abc123 --confirm-name scl_abc123'
    );
    expect(stderr).not.toContain('Use `--yes`');
  });

  it('should cancel cleanly when the user declines the confirmation prompt', async () => {
    let deleteCalled = false;

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects',
      (_req, res) => {
        res.json({ projects: [] });
      }
    );
    client.scenario.delete('/v1/connect/connectors/:clientId', (_req, res) => {
      deleteCalled = true;
      res.statusCode = 200;
      res.end();
    });

    client.setArgv('connect', 'delete', 'scl_abc123');

    const exitCodePromise = connect(client);

    await expect(client.stderr).toOutput('Delete connector scl_abc123?');
    client.stdin.write('n\n');

    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(deleteCalled).toBe(false);
    expect(client.stderr.getFullOutput()).toContain('Canceled');
  });

  describe('--json without --yes, as before 68.7.0', () => {
    let requests: string[];

    beforeEach(() => {
      requests = [];
      client.scenario.get('/v1/connect/connectors/:clientId', (req, res) => {
        requests.push(req.path);
        if (req.params.clientId === 'scl_missing') {
          res.statusCode = 404;
          res.json({ error: { code: 'not_found', message: 'Not Found' } });
          return;
        }
        res.json({ id: 'scl_abc123', uid: 'slack/my-bot' });
      });
      client.scenario.get(
        '/v1/connect/connectors/:clientId/projects',
        (req, res) => {
          requests.push(req.path);
          res.json({
            projects: [{ clientId: 'scl_abc123', projectId: 'prj_1' }],
          });
        }
      );
    });

    it.each([
      [['scl_abc123', '--format=json']],
      [['scl_abc123', '--json']],
      [['scl_missing', '--json']],
      [['scl_abc123', '--json', '--disconnect-all']],
    ])('fails with exit 2 before any request for %j', async args => {
      client.setArgv('connect', 'delete', ...args);

      expect(await connect(client)).toBe(2);
      expect(requests).toEqual([]);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain(
        '--json requires --yes to skip confirmation prompts'
      );
    });

    it('still stops an agent at the approval', async () => {
      client.isAgent = true;
      client.setArgv(
        'connect',
        'delete',
        'scl_abc123',
        '--json',
        '--disconnect-all'
      );

      expect(await connect(client)).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'confirmation_required',
      });
      expect(client.stderr.getFullOutput()).not.toContain(
        '--json requires --yes'
      );
    });
  });

  it('should emit a JSON receipt on success with --format=json --yes', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot', name: 'My Bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects',
      (_req, res) => {
        res.json({ projects: [] });
      }
    );
    client.scenario.delete('/v1/connect/connectors/:clientId', (_req, res) => {
      res.statusCode = 200;
      res.end();
    });

    client.setArgv(
      'connect',
      'delete',
      'slack/my-bot',
      '--format=json',
      '--confirm-name',
      'scl_abc123'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    const stdout = client.stdout.getFullOutput().trim();
    const parsed = JSON.parse(stdout);
    expect(parsed).toEqual({
      id: 'scl_abc123',
      uid: 'slack/my-bot',
      removed: true,
    });
  });

  it('should hit the API with the resolved scl_ id, not the input uid', async () => {
    let getProjectsClientId = '';
    let deleteClientId = '';

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects',
      (req, res) => {
        getProjectsClientId = req.params.clientId;
        res.json({ projects: [] });
      }
    );
    client.scenario.delete('/v1/connect/connectors/:clientId', (req, res) => {
      deleteClientId = req.params.clientId;
      res.statusCode = 200;
      res.end();
    });

    client.setArgv(
      'connect',
      'delete',
      'slack/my-bot',
      '--confirm-name',
      'scl_abc123'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(getProjectsClientId).toBe('scl_abc123');
    expect(deleteClientId).toBe('scl_abc123');
  });

  it.each([
    ['rm', false],
    ['del', false],
    ['remove', true],
  ])('runs as %s (deprecated: %s)', async (name, deprecated) => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot', name: 'My Bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects',
      (_req, res) => {
        res.json({ projects: [] });
      }
    );
    client.scenario.delete('/v1/connect/connectors/:clientId', (_req, res) => {
      res.statusCode = 200;
      res.end();
    });

    client.setArgv(
      'connect',
      name,
      'slack/my-bot',
      '--confirm-name',
      'scl_abc123'
    );

    expect(await connect(client)).toBe(0);
    const warning =
      '`vercel connect remove` is deprecated. Use `vercel connect delete`.';
    if (deprecated) {
      expect(client.stderr.getFullOutput()).toContain(warning);
    } else {
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    }
  });

  describe('approval', () => {
    let deleted: string[];

    type Handler = Parameters<typeof client.scenario.get>[1];

    function useConnector(
      uid = 'slack/my-bot',
      projects: unknown[] | Handler = []
    ) {
      deleted = [];
      client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
        res.json({ id: 'scl_abc123', uid, name: 'My Bot' });
      });
      client.scenario.get(
        '/v1/connect/connectors/:clientId/projects',
        typeof projects === 'function'
          ? projects
          : (_req, res) => {
              res.json({ projects });
            }
      );
      client.scenario.delete('/v1/connect/connectors/:clientId', (req, res) => {
        deleted.push(req.params.clientId);
        res.statusCode = 200;
        res.end();
      });
    }

    it('shows a person the connector and what it disconnects', async () => {
      useConnector('slack/my-bot', [
        { clientId: 'scl_abc123', projectId: 'prj_1' },
      ]);
      client.setArgv('connect', 'delete', 'slack/my-bot', '--disconnect-all');
      const exitCode = connect(client);

      await expect(client.stderr).toOutput('Delete connector scl_abc123?');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Deletes connector slack/my-bot.');
      expect(stderr).toContain('Disconnects 1 connected project.');
      expect(stderr).toContain('This cannot be undone.');
      client.stdin.write('y\n');

      expect(await exitCode).toBe(0);
      expect(deleted).toEqual(['scl_abc123']);
    });

    describe('--disconnect-all', () => {
      const projects = [
        { clientId: 'scl_abc123', projectId: 'prj_2' },
        { clientId: 'scl_abc123', projectId: 'prj_1' },
      ];
      // The project IDs are sorted, so the order the API lists them in
      // doesn't change the digest.
      const digest = effectsDigest({
        connectorId: 'scl_abc123',
        projectIds: ['prj_1', 'prj_2'],
      });

      it('stops an agent with the digest in data and the next command', async () => {
        useConnector('slack/my-bot', projects);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('connect', 'delete', 'scl_abc123', '--disconnect-all');

        expect(await connect(client)).toBe(2);
        expect(deleted).toEqual([]);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          reason: 'confirmation_required',
          data: { target: 'scl_abc123', effectsDigest: digest },
          next: [
            {
              command: `vercel connect delete scl_abc123 --disconnect-all --confirm-name scl_abc123 --effects-digest ${digest}`,
            },
          ],
        });
      });

      it('deletes for an agent with --confirm-name and the digest', async () => {
        useConnector('slack/my-bot', projects);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'connect',
          'delete',
          'scl_abc123',
          '--disconnect-all',
          '--confirm-name',
          'scl_abc123',
          '--effects-digest',
          digest
        );

        expect(await connect(client)).toBe(0);
        expect(deleted).toEqual(['scl_abc123']);
      });

      it('deletes nothing when a project connected since the preview', async () => {
        useConnector('slack/my-bot', [
          ...projects,
          { clientId: 'scl_abc123', projectId: 'prj_3' },
        ]);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'connect',
          'delete',
          'scl_abc123',
          '--disconnect-all',
          '--confirm-name',
          'scl_abc123',
          '--effects-digest',
          digest
        );

        expect(await connect(client)).toBe(1);
        expect(deleted).toEqual([]);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          reason: 'effects_changed',
        });
      });

      /** Serves `pages` one at a time, following `cursor`. */
      function usePagedConnector(pages: unknown[][], failPage?: number) {
        useConnector('slack/my-bot', (req, res) => {
          const page = Number(req.query.cursor ?? 0);
          if (page === failPage) {
            res.status(403).json({ error: { message: 'boom' } });
            return;
          }
          res.json({
            projects: pages[page],
            ...(page + 1 < pages.length && { cursor: String(page + 1) }),
          });
        });
      }

      const firstPage = [{ clientId: 'scl_abc123', projectId: 'prj_1' }];
      const secondPage = [{ clientId: 'scl_abc123', projectId: 'prj_2' }];

      it('counts and digests the projects on every page', async () => {
        usePagedConnector([firstPage, secondPage]);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('connect', 'delete', 'scl_abc123', '--disconnect-all');

        expect(await connect(client)).toBe(2);
        expect(deleted).toEqual([]);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          data: {
            effectsDigest: digest,
            effects: expect.arrayContaining([
              'Disconnects 2 connected projects.',
            ]),
          },
        });
      });

      it('deletes nothing when a project on a later page changed', async () => {
        usePagedConnector([
          firstPage,
          [{ clientId: 'scl_abc123', projectId: 'prj_3' }],
        ]);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'connect',
          'delete',
          'scl_abc123',
          '--disconnect-all',
          '--confirm-name',
          'scl_abc123',
          '--effects-digest',
          digest
        );

        expect(await connect(client)).toBe(1);
        expect(deleted).toEqual([]);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          reason: 'effects_changed',
        });
      });

      it('deletes nothing on an approval that covered only the first page', async () => {
        usePagedConnector([firstPage, secondPage]);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'connect',
          'delete',
          'scl_abc123',
          '--disconnect-all',
          '--confirm-name',
          'scl_abc123',
          '--effects-digest',
          effectsDigest({ connectorId: 'scl_abc123', projectIds: ['prj_1'] })
        );

        expect(await connect(client)).toBe(1);
        expect(deleted).toEqual([]);
      });

      it('asks nothing and deletes nothing when a page fails for an agent', async () => {
        usePagedConnector([firstPage, secondPage], 1);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('connect', 'delete', 'scl_abc123', '--disconnect-all');

        expect(await connect(client)).toBe(1);
        expect(deleted).toEqual([]);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('Failed to list connected projects');
        expect(stderr).not.toContain('Delete connector scl_abc123?');
      });

      it('shows a person every page in the preview', async () => {
        usePagedConnector([firstPage, secondPage]);
        client.setArgv('connect', 'delete', 'scl_abc123', '--disconnect-all');
        const exitCode = connect(client);

        await expect(client.stderr).toOutput('Delete connector scl_abc123?');
        expect(client.stderr.getFullOutput()).toContain(
          'Disconnects 2 connected projects.'
        );
        client.stdin.write('y\n');

        expect(await exitCode).toBe(0);
        expect(deleted).toEqual(['scl_abc123']);
      });

      it('gives a script without a terminal the same digest as an agent', async () => {
        usePagedConnector([firstPage, secondPage]);
        client.stdin.isTTY = false;
        client.setArgv('connect', 'delete', 'scl_abc123', '--disconnect-all');

        expect(await connect(client)).toBe(1);
        expect(deleted).toEqual([]);
        expect(client.stderr.getFullOutput()).toContain(
          `--effects-digest ${digest}`
        );
      });

      it("deletes for a person running an agent's approved command", async () => {
        usePagedConnector([firstPage, secondPage]);
        client.stdin.isTTY = false;
        client.setArgv(
          'connect',
          'delete',
          'scl_abc123',
          '--disconnect-all',
          '--confirm-name',
          'scl_abc123',
          '--effects-digest',
          digest
        );

        expect(await connect(client)).toBe(0);
        expect(deleted).toEqual(['scl_abc123']);
      });

      it('reads every page for --yes with --effects-digest', async () => {
        usePagedConnector([firstPage, secondPage]);
        client.stdin.isTTY = false;
        client.setArgv(
          'connect',
          'delete',
          'scl_abc123',
          '--disconnect-all',
          '--yes',
          '--effects-digest',
          digest
        );

        expect(await connect(client)).toBe(0);
        expect(deleted).toEqual(['scl_abc123']);
      });

      it('reads the projects once for --yes without a digest, as before', async () => {
        const pagesRead: unknown[] = [];
        useConnector('slack/my-bot', (req, res) => {
          pagesRead.push(req.query.cursor);
          res.json({ projects: firstPage, cursor: '1' });
        });
        client.stdin.isTTY = false;
        client.setArgv(
          'connect',
          'delete',
          'scl_abc123',
          '--disconnect-all',
          '--yes'
        );

        expect(await connect(client)).toBe(0);
        expect(pagesRead).toEqual([undefined]);
        expect(deleted).toEqual(['scl_abc123']);
      });

      it('needs no digest when no projects are connected', async () => {
        useConnector('slack/my-bot', []);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'connect',
          'delete',
          'scl_abc123',
          '--disconnect-all',
          '--confirm-name',
          'scl_abc123'
        );

        expect(await connect(client)).toBe(0);
        expect(deleted).toEqual(['scl_abc123']);
      });
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      useConnector();
      client.stdin.isTTY = false;
      client.setArgv('connect', 'delete', 'scl_abc123', '--yes', '--json');

      expect(await connect(client)).toBe(0);
      expect(deleted).toEqual(['scl_abc123']);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        id: 'scl_abc123',
        uid: 'slack/my-bot',
        removed: true,
        warnings: [
          {
            reason: 'deprecated',
            message:
              '--yes is deprecated for this command. Use --confirm-name scl_abc123.',
          },
        ],
      });
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      useConnector();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('connect', 'delete', 'scl_abc123', ...flags);

      expect(await connect(client)).toBe(2);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'delete',
          noun: 'connector',
          target: 'scl_abc123',
          effects: [
            'Deletes connector slack/my-bot.',
            'This cannot be undone.',
          ],
        },
        next: [
          {
            command:
              'vercel connect delete scl_abc123 --confirm-name scl_abc123',
          },
        ],
      });
    });

    it('names a connector chosen by UID by its ID in the suggested command', async () => {
      const uid = 'x & calc.exe';
      useConnector(uid);
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('connect', 'delete', uid);

      expect(await connect(client)).toBe(2);
      expect(deleted).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.next[0].command).toBe(
        'vercel connect delete scl_abc123 --confirm-name scl_abc123'
      );
      expect(payload.next[0].command).not.toContain('calc.exe');
    });

    it('names the connector by its ID when --confirm-name comes first', async () => {
      const uid = 'x & calc.exe';
      useConnector(uid);
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('connect', 'delete', '--confirm-name', uid, uid);

      expect(await connect(client)).toBe(2);
      expect(deleted).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.next[0].command).toBe(
        'vercel connect delete scl_abc123 --confirm-name scl_abc123'
      );
      expect(payload.next[0].command).not.toContain('calc.exe');
    });

    it('deletes the connector for an agent with --confirm-name', async () => {
      useConnector();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'connect',
        'delete',
        'slack/my-bot',
        '--confirm-name',
        'scl_abc123'
      );

      expect(await connect(client)).toBe(0);
      expect(deleted).toEqual(['scl_abc123']);
    });

    it('deletes nothing when --confirm-name names another connector', async () => {
      useConnector();
      client.setArgv(
        'connect',
        'delete',
        'scl_abc123',
        '--confirm-name',
        'scl_other'
      );

      expect(await connect(client)).toBe(2);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "scl_other", not the connector ID "scl_abc123". Nothing was changed.'
      );
    });

    it('deletes nothing with --json and an empty --confirm-name', async () => {
      useConnector();
      client.setArgv(
        'connect',
        'delete',
        'scl_abc123',
        '--json',
        '--confirm-name',
        ''
      );

      expect(await connect(client)).toBe(2);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'invalid_arguments',
        message: expect.stringContaining(
          '--confirm-name is "", not the connector ID "scl_abc123".'
        ),
      });
      expect(client.stderr.getFullOutput()).not.toContain(
        '--json requires --yes'
      );
    });

    it('checks the connector exists before asking for approval', async () => {
      client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
        res.statusCode = 404;
        res.json({ error: { code: 'not_found', message: 'Not Found' } });
      });
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('connect', 'delete', 'scl_missing');

      expect(await connect(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('No connector found for');
      expect(client.stdout.getFullOutput()).not.toContain(
        'confirmation_required'
      );
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      useConnector();
      client.setArgv(
        'connect',
        'delete',
        'scl_abc123',
        '--confirm-name',
        'scl_abc123'
      );

      expect(await connect(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:delete', value: 'delete' },
        { key: 'argument:client', value: '[REDACTED]' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });
});
