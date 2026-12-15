import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import deployHooks from '../../../../src/commands/deploy-hooks';
import { useUser } from '../../../mocks/user';
import { useTeams } from '../../../mocks/team';
import { defaultProject, useProject } from '../../../mocks/project';
import { client } from '../../../mocks/client';

const gitLink = {
  type: 'github' as const,
  repo: 'user/repo',
  repoId: 1010,
  org: 'acme',
  gitCredentialId: '',
  sourceless: true,
  createdAt: 1,
  updatedAt: 1,
  productionBranch: 'main',
};

describe('deploy-hooks', () => {
  describe('--help', () => {
    it('tracks telemetry for top-level help', async () => {
      client.setArgv('deploy-hooks', '--help');
      const exitCode = await deployHooks(client);
      expect(exitCode).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'deploy-hooks' },
      ]);
    });

    it('tracks telemetry for create --help', async () => {
      client.setArgv('deploy-hooks', 'create', '--help');
      const exitCode = await deployHooks(client);
      expect(exitCode).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'deploy-hooks:create' },
      ]);
    });
  });

  describe('list', () => {
    it('prints deploy hooks from the linked project', async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        name: 'hooked',
        link: {
          ...gitLink,
          deployHooks: [
            {
              id: 'hk_1',
              name: 'CMS',
              ref: 'main',
              url: 'https://api.vercel.com/v1/integrations/deploy/foo/hk_1',
              createdAt: 1000,
            },
          ],
        },
      });

      client.setArgv('deploy-hooks', 'ls', '--project', 'hooked');
      const exitCode = await deployHooks(client);
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain('CMS');
      expect(client.stderr.getFullOutput()).toContain('hk_1');
    });
  });

  describe('create', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      ['--git-branch', undefined],
      ['--git-branch=', undefined],
      ['--ref', '--ref'],
      ['-r', '-r'],
    ])('POSTs deploy hook with %s and prints JSON in non-interactive mode', async (flag, deprecated) => {
      useUser();
      useTeams('team_dummy');
      const { project } = useProject({
        ...defaultProject,
        name: 'p',
        id: 'prj_hook',
        link: {
          ...gitLink,
          deployHooks: [],
        },
      });

      client.scenario.post(
        `/v2/projects/${project.id}/deploy-hooks`,
        (req, res) => {
          expect(req.body).toEqual({ name: 'from-ci', ref: 'staging' });
          res.json({
            ...project,
            link: {
              ...gitLink,
              deployHooks: [
                {
                  id: 'hk_new',
                  name: 'from-ci',
                  ref: 'staging',
                  url: 'https://api.vercel.com/v1/integrations/deploy/prj_hook/hk_new',
                  createdAt: 2000,
                },
              ],
            },
          });
        }
      );

      client.setArgv(
        'deploy-hooks',
        'create',
        'from-ci',
        ...(flag.endsWith('=') ? [`${flag}staging`] : [flag, 'staging']),
        '--project',
        project.name!,
        '--non-interactive'
      );
      client.nonInteractive = true;

      const exitCode = await deployHooks(client);
      expect(exitCode).toEqual(0);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.status).toBe('ok');
      expect(payload.hook.id).toBe('hk_new');
      expect(payload.hook.url).toContain('hk_new');
      // The hook ID can trigger a deploy, so it must stay out of telemetry.
      expect(
        client.telemetryEventStore.readonlyEvents.map(event => event.value)
      ).not.toContain('hk_new');
      if (deprecated) {
        expect(client.stderr.getFullOutput()).toContain(
          `! ${deprecated} is deprecated. Use --git-branch.`
        );
      } else {
        expect(client.stderr.getFullOutput()).not.toContain('deprecated');
      }
    });

    it('rejects --ref with --git-branch before creating a hook', async () => {
      useUser();
      useTeams('team_dummy');
      const { project } = useProject({
        ...defaultProject,
        name: 'p',
        link: { ...gitLink, deployHooks: [] },
      });
      let created = false;
      client.scenario.post(
        `/v2/projects/${project.id}/deploy-hooks`,
        (_req, res) => {
          created = true;
          res.json(project);
        }
      );

      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code}`);
      }) as () => never);

      client.setArgv(
        'deploy-hooks',
        'create',
        'both',
        '--ref',
        'main',
        '--git-branch',
        'main',
        '--project',
        'p',
        '--non-interactive'
      );
      client.nonInteractive = true;

      await expect(deployHooks(client)).rejects.toThrow('exit:2');
      expect(created).toBe(false);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: "Can't use --ref with --git-branch. Use --git-branch.",
      });
    });

    it('rejects -r with --git-branch in human mode', async () => {
      client.setArgv(
        'deploy-hooks',
        'create',
        'both',
        '-r',
        'main',
        '--git-branch',
        'main'
      );

      const exitCode = await deployHooks(client);
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't use -r with --git-branch. Use --git-branch."
      );
    });

    it('tracks telemetry without the hook name or branch', async () => {
      client.setArgv(
        'deploy-hooks',
        'create',
        'secret-hook',
        '--ref',
        'secret-ref',
        '--git-branch',
        'secret-branch'
      );

      await deployHooks(client);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:create', value: 'create' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'option:git-branch', value: '[REDACTED]' },
        { key: 'option:ref', value: '[REDACTED]' },
      ]);
    });

    it('errors in non-interactive mode when --git-branch is missing', async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        name: 'p',
        link: { ...gitLink, deployHooks: [] },
      });

      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code}`);
      }) as () => never);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      client.setArgv(
        'deploy-hooks',
        'create',
        'noref',
        '--project',
        'p',
        '--non-interactive'
      );
      client.nonInteractive = true;

      await expect(deployHooks(client)).rejects.toThrow('exit:2');
      const payload = JSON.parse(
        logSpy.mock.calls[logSpy.mock.calls.length - 1][0] as string
      );
      expect(payload.status).toBe('error');
      expect(payload.message).toContain('Pass `--git-branch <BRANCH>`.');
      expect(payload.next[0].command).toContain(
        'deploy-hooks create noref --git-branch <BRANCH>'
      );
      expect(JSON.stringify(payload)).not.toContain('--ref');
    });
  });

  describe('remove', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('DELETEs deploy hook with --yes in non-interactive mode', async () => {
      useUser();
      useTeams('team_dummy');
      const { project } = useProject({
        ...defaultProject,
        name: 'p',
        link: {
          ...gitLink,
          deployHooks: [
            {
              id: 'hk_del',
              name: 'x',
              ref: 'main',
              url: 'https://example.com',
              createdAt: 1,
            },
          ],
        },
      });

      let deleted = false;
      client.scenario.delete(
        `/v2/projects/${project.id}/deploy-hooks/hk_del`,
        (_req, res) => {
          deleted = true;
          res.status(204).end();
        }
      );

      client.setArgv(
        'deploy-hooks',
        'rm',
        'hk_del',
        '--project',
        project.name!,
        '--yes',
        '--non-interactive'
      );
      client.nonInteractive = true;

      const exitCode = await deployHooks(client);
      expect(exitCode).toEqual(0);
      expect(deleted).toBe(true);
    });

    it.each([
      ['delete', false],
      ['del', false],
      ['remove', true],
    ])('runs as %s (deprecated: %s)', async (name, deprecated) => {
      useUser();
      useTeams('team_dummy');
      const { project } = useProject({
        ...defaultProject,
        name: 'p',
        link: {
          ...gitLink,
          deployHooks: [
            {
              id: 'hk_del',
              name: 'x',
              ref: 'main',
              url: 'https://example.com',
              createdAt: 1,
            },
          ],
        },
      });
      client.scenario.delete(
        `/v2/projects/${project.id}/deploy-hooks/hk_del`,
        (_req, res) => {
          res.status(204).end();
        }
      );

      client.setArgv(
        'deploy-hooks',
        name,
        'hk_del',
        '--project',
        project.name!,
        '--confirm-name',
        'hk_del',
        '--non-interactive'
      );
      client.nonInteractive = true;

      const exitCode = await deployHooks(client);
      expect(exitCode).toEqual(0);
      const warning =
        '`vercel deploy-hooks remove` is deprecated. Use `vercel deploy-hooks delete`.';
      if (deprecated) {
        expect(client.stderr.getFullOutput()).toContain(warning);
      } else {
        expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
      }
    });

    describe('approval', () => {
      let deleted: string[];
      let projectName: string;

      beforeEach(() => {
        deleted = [];
        useUser();
        useTeams('team_dummy');
        const { project } = useProject({
          ...defaultProject,
          name: 'p',
          link: {
            ...gitLink,
            deployHooks: [
              {
                id: 'hk_del',
                name: 'cms-publish',
                ref: 'main',
                url: 'https://api.vercel.com/v1/integrations/deploy/secret-hook',
                createdAt: 1,
              },
            ],
          },
        });
        projectName = project.name!;
        client.scenario.delete(
          `/v2/projects/${project.id}/deploy-hooks/hk_del`,
          (_req, res) => {
            deleted.push('hk_del');
            res.status(204).end();
          }
        );
      });

      const effects = [
        'Deletes deploy hook cms-publish for branch main from project p.',
        'Anything that calls its URL can no longer trigger a deployment.',
        'This cannot be undone.',
      ];

      it('shows a person the hook, and exits 0 when they answer no', async () => {
        client.setArgv(
          'deploy-hooks',
          'rm',
          'hk_del',
          '--project',
          projectName
        );
        const exitCode = deployHooks(client);

        await expect(client.stderr).toOutput('Delete deploy hook hk_del?');
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(effects[0]);
        expect(stderr).not.toContain('secret-hook');
        client.stdin.write('n\n');

        expect(await exitCode).toEqual(0);
        expect(deleted).toEqual([]);
      });

      it('deletes the hook when a person answers yes', async () => {
        client.setArgv(
          'deploy-hooks',
          'rm',
          'hk_del',
          '--project',
          projectName
        );
        const exitCode = deployHooks(client);

        await expect(client.stderr).toOutput('Delete deploy hook hk_del?');
        client.stdin.write('y\n');

        expect(await exitCode).toEqual(0);
        expect(deleted).toEqual(['hk_del']);
      });

      it('needs approval in non-interactive mode, with exit 1 as before', async () => {
        client.nonInteractive = true;
        client.setArgv(
          'deploy-hooks',
          'rm',
          'hk_del',
          '--project',
          projectName,
          '--non-interactive'
        );

        expect(await deployHooks(client)).toEqual(1);
        expect(deleted).toEqual([]);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'confirmation_required',
          next: [
            {
              command:
                'vercel deploy-hooks rm hk_del --project p --non-interactive --confirm-name hk_del',
            },
          ],
        });
        expect(payload.next[0].command).not.toContain('--yes');
        expect(JSON.stringify(payload)).not.toContain('secret-hook');
      });

      it('keeps --yes working for scripts, with a deprecation warning', async () => {
        client.stdin.isTTY = false;
        client.setArgv(
          'deploy-hooks',
          'rm',
          'hk_del',
          '--project',
          projectName,
          '--yes'
        );

        expect(await deployHooks(client)).toEqual(0);
        expect(deleted).toEqual(['hk_del']);
        expect(client.stderr.getFullOutput()).toContain(
          '--yes is deprecated for this command. Use --confirm-name hk_del.'
        );
      });

      it('no longer asks a person who passes --yes', async () => {
        client.setArgv(
          'deploy-hooks',
          'rm',
          'hk_del',
          '--project',
          projectName,
          '--yes'
        );

        expect(await deployHooks(client)).toEqual(0);
        expect(deleted).toEqual(['hk_del']);
        expect(client.stderr.getFullOutput()).not.toContain('(y/N)');
      });

      it.each([
        ['y', ['hk_del']],
        ['n', []],
      ])('keeps reading a piped %s', async (answer, expected) => {
        client.stdin.isTTY = false;
        client.setArgv(
          'deploy-hooks',
          'rm',
          'hk_del',
          '--project',
          projectName
        );
        const exitCode = deployHooks(client);

        await expect(client.stderr).toOutput(
          'Delete deploy hook hk_del? (y/N)'
        );
        client.stdin.write(`${answer}\n`);

        expect(await exitCode).toEqual(0);
        expect(deleted).toEqual(expected);
      });

      it.each([
        [[]],
        [['--yes']],
      ])('stops an agent passing %j, naming the command to run', async flags => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'deploy-hooks',
          'rm',
          'hk_del',
          '--project',
          projectName,
          ...flags
        );

        expect(await deployHooks(client)).toEqual(2);
        expect(deleted).toEqual([]);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
          data: {
            consequence: 'destructive',
            kind: 'delete',
            noun: 'deploy hook',
            target: 'hk_del',
            effects,
          },
          next: [
            {
              command:
                'vercel deploy-hooks rm hk_del --project p --confirm-name hk_del',
            },
          ],
        });
      });

      it('deletes the hook for an agent with --confirm-name', async () => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'deploy-hooks',
          'rm',
          'hk_del',
          '--project',
          projectName,
          '--confirm-name',
          'hk_del'
        );

        expect(await deployHooks(client)).toEqual(0);
        expect(deleted).toEqual(['hk_del']);
      });

      it('deletes nothing when --confirm-name names another hook', async () => {
        client.setArgv(
          'deploy-hooks',
          'rm',
          'hk_del',
          '--project',
          projectName,
          '--confirm-name',
          'hk_other'
        );

        expect(await deployHooks(client)).toEqual(2);
        expect(deleted).toEqual([]);
        expect(client.stderr.getFullOutput()).toContain(
          '--confirm-name is "hk_other", not the deploy hook ID "hk_del". Nothing was changed.'
        );
      });

      it('checks the hook exists before asking for approval', async () => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'deploy-hooks',
          'rm',
          'hk_missing',
          '--project',
          projectName
        );
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
          throw new Error('exit');
        }) as () => never);

        await expect(deployHooks(client)).rejects.toThrow('exit');
        expect(exitSpy).toHaveBeenCalledWith(1);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload.reason).toBe('not_found');
        expect(deleted).toEqual([]);
      });

      it('tracks the approval and redacts --confirm-name', async () => {
        client.setArgv(
          'deploy-hooks',
          'rm',
          'hk_del',
          '--project',
          projectName,
          '--confirm-name',
          'hk_del'
        );

        expect(await deployHooks(client)).toEqual(0);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:delete', value: 'rm' },
          { key: 'argument:id', value: '[REDACTED]' },
          { key: 'option:project', value: '[REDACTED]' },
          { key: 'option:confirm-name', value: '[REDACTED]' },
          { key: 'approval', value: 'destructive:approved' },
        ]);
      });
    });
  });
});
