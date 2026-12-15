import { describe, it, expect, vi } from 'vitest';
import { join } from 'path';
import { outputFile } from 'fs-extra';
import domains from '../../../../src/commands/domains';
import chars from '../../../../src/util/output/chars';
import { client } from '../../../mocks/client';
import {
  readJsonResult,
  readJsonError,
} from '../../../helpers/read-json-output';
import { useDomain } from '../../../mocks/domains';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

describe('domains add', () => {
  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'domains';
      const subcommand = 'add';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = domains(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  describe('[name]', () => {
    it('adds a domain to the team without a project', async () => {
      useUser();
      const domain = useDomain();
      client.setArgv('domains', 'add', domain.name);
      client.scenario.post('/v7/domains', (req, res) => {
        // v7 defaults `zone` to false, so the CLI must opt in explicitly to
        // keep creating DNS zones.
        expect(req.body).toEqual({ name: domain.name, zone: true });
        res.json({ domain });
      });
      const exitCode = await domains(client);
      expect(exitCode, 'exit code for "domains"').toEqual(0);

      await expect(client.stderr).toOutput(`Domain ${domain.name} added to`);
      // When no project is provided, we must not print project/deployment
      // oriented configuration guidance.
      const fullOutput = client.stderr.getFullOutput();
      expect(fullOutput).not.toContain(
        'This domain is not configured properly'
      );
      expect(fullOutput).not.toContain(
        'automatically get assigned to your latest production deployment'
      );

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:add',
          value: 'add',
        },
        {
          key: 'argument:domain',
          value: '[REDACTED]',
        },
        { key: 'output:domain-id', value: domain.id },
      ]);
    });

    it('errors with a specific message for a subdomain without a project', async () => {
      useUser();
      client.setArgv('domains', 'add', 'sub.example.com');
      const exitCode = await domains(client);
      expect(exitCode, 'exit code for "domains"').toEqual(1);

      await expect(client.stderr).toOutput(
        'Only apex domains can be added without a project. To add the subdomain sub.example.com, pass a project: vercel domains add sub.example.com <project>'
      );
    });

    describe('[project]', () => {
      it('points to `domains verify` when the domain is misconfigured', async () => {
        useUser();
        const domain = useDomain();
        const { project } = useProject();
        client.setArgv('domains', 'add', domain.name, String(project.name));
        client.scenario.post(`/projects/${project.name}/alias`, (_req, res) => {
          res.json([{ domain: domain.name }]);
        });
        client.scenario.get(
          `/:version/domains/${domain.name}/config`,
          (_req, res) => {
            res.json({ misconfigured: true });
          }
        );
        const exitCode = await domains(client);
        expect(exitCode, 'exit code for "domains"').toEqual(0);

        await expect(client.stderr).toOutput(
          `This domain is not configured properly. Run \`vercel domains verify ${domain.name}\``
        );
        const fullOutput = client.stderr.getFullOutput();
        expect(fullOutput).not.toContain('76.76.21.21');
      });

      describe('--redirect', () => {
        /**
         * A user, a domain, and a project. The domain is added, or already on
         * the project with `assigned`; `current` is its project domain before
         * the redirect. Returns what each redirect PATCH sent.
         */
        function useRedirect(
          opts: {
            assigned?: boolean;
            current?: Record<string, unknown>;
            /** The API's rejection of the redirect PATCH. */
            reject?: { code: string; message: string };
          } = {}
        ) {
          useUser();
          const domain = useDomain();
          const { project } = useProject();
          const sent: unknown[] = [];
          client.scenario.post(
            `/projects/${project.name}/alias`,
            (_req, res) => {
              if (opts.assigned) {
                res.status(400).json({
                  error: {
                    code: 'ALIAS_DOMAIN_EXIST',
                    message: 'already assigned',
                    project: { id: project.id, name: project.name },
                  },
                });
                return;
              }
              res.json([{ domain: domain.name }]);
            }
          );
          client.scenario.get(
            `/v9/projects/${project.name}/domains/${domain.name}`,
            (_req, res) => {
              res.json({
                name: domain.name,
                apexName: domain.name,
                projectId: project.id,
                verified: true,
                ...opts.current,
              });
            }
          );
          client.scenario.patch(
            `/v9/projects/${project.name}/domains/${domain.name}`,
            (req, res) => {
              sent.push(req.body);
              if (opts.reject) {
                res.status(400).json({ error: opts.reject });
                return;
              }
              res.json({ name: domain.name });
            }
          );
          client.scenario.get(
            `/:version/domains/${domain.name}/config`,
            (_req, res) => {
              res.json({});
            }
          );
          return { domain, project, sent };
        }

        it('adds the domain, then redirects it with the requested status code', async () => {
          const { domain, project, sent } = useRedirect();
          client.setArgv(
            'domains',
            'add',
            domain.name,
            String(project.name),
            '--redirect',
            'primary.com',
            '--redirect-status-code',
            '308'
          );

          expect(await domains(client)).toEqual(0);
          expect(sent).toEqual([
            {
              redirect: 'primary.com',
              redirectStatusCode: 308,
              gitBranch: null,
            },
          ]);
          // The API rejects a null customEnvironmentId with bad_request.
          expect(sent[0]).not.toHaveProperty('customEnvironmentId');
          await expect(client.stderr).toOutput(
            `Redirects to primary.com (308).`
          );
          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            { key: 'subcommand:add', value: 'add' },
            { key: 'argument:domain', value: '[REDACTED]' },
            { key: 'argument:project', value: '[REDACTED]' },
            { key: 'option:redirect', value: '[REDACTED]' },
            { key: 'option:redirect-status-code', value: '308' },
          ]);
        });

        it('gives a new redirect the temporary 307 code', async () => {
          const { domain, project, sent } = useRedirect();
          client.setArgv(
            'domains',
            'add',
            domain.name,
            String(project.name),
            '--redirect',
            'primary.com'
          );

          expect(await domains(client)).toEqual(0);
          expect(sent).toMatchObject([
            { redirect: 'primary.com', redirectStatusCode: 307 },
          ]);
        });

        it('keeps the current status code when --redirect-status-code is left out, and says what changed', async () => {
          const { domain, project, sent } = useRedirect({
            assigned: true,
            current: { redirect: 'old.com', redirectStatusCode: 308 },
          });
          client.setArgv(
            'domains',
            'add',
            domain.name,
            String(project.name),
            '--redirect',
            'primary.com'
          );

          expect(await domains(client)).toEqual(0);
          // Not quietly downgraded to 307.
          expect(sent).toMatchObject([
            { redirect: 'primary.com', redirectStatusCode: 308 },
          ]);
          await expect(client.stderr).toOutput(
            'Changed its redirect from old.com (308) to primary.com (308).'
          );
        });

        it("keeps the domain's git branch and custom environment", async () => {
          // The API sets both to whatever the request sends, null if absent.
          const { domain, project, sent } = useRedirect({
            assigned: true,
            current: { gitBranch: 'staging', customEnvironmentId: 'env_1' },
          });
          client.setArgv(
            'domains',
            'add',
            domain.name,
            String(project.name),
            '--redirect',
            'primary.com'
          );

          expect(await domains(client)).toEqual(0);
          expect(sent).toEqual([
            {
              redirect: 'primary.com',
              redirectStatusCode: 307,
              gitBranch: 'staging',
              customEnvironmentId: 'env_1',
            },
          ]);
        });

        it('sends nothing when the domain already redirects that way', async () => {
          const { domain, project, sent } = useRedirect({
            assigned: true,
            current: { redirect: 'primary.com', redirectStatusCode: 307 },
          });
          client.setArgv(
            'domains',
            'add',
            domain.name,
            String(project.name),
            '--redirect',
            'primary.com'
          );

          expect(await domains(client)).toEqual(0);
          expect(sent).toEqual([]);
          await expect(client.stderr).toOutput(
            'It already redirects to primary.com (307).'
          );
        });

        describe('with --json', () => {
          function run(domainName: string, projectName: string) {
            client.setArgv(
              'domains',
              'add',
              domainName,
              projectName,
              '--redirect',
              'primary.com',
              '--json'
            );
            return domains(client);
          }

          it('reports the redirect on a domain it added', async () => {
            const { domain, project, sent } = useRedirect();

            expect(await run(domain.name, String(project.name))).toEqual(0);
            expect(sent).toHaveLength(1);
            expect(readJsonResult(client)).toMatchObject({
              domain: {
                name: domain.name,
                project: project.name,
                redirect: 'primary.com',
                redirectStatusCode: 307,
              },
              outcome: 'added',
            });
          });

          it('is an update when only the redirect changed', async () => {
            const { domain, project, sent } = useRedirect({
              assigned: true,
              current: { redirect: 'old.com', redirectStatusCode: 308 },
            });

            expect(await run(domain.name, String(project.name))).toEqual(0);
            expect(sent).toHaveLength(1);
            expect(readJsonResult(client)).toMatchObject({
              domain: { redirect: 'primary.com', redirectStatusCode: 308 },
              outcome: 'updated',
            });
          });

          it('is unchanged when the domain already redirects that way', async () => {
            const { domain, project, sent } = useRedirect({
              assigned: true,
              current: { redirect: 'primary.com', redirectStatusCode: 307 },
            });

            expect(await run(domain.name, String(project.name))).toEqual(0);
            expect(sent).toEqual([]);
            expect(readJsonResult(client)).toMatchObject({
              domain: { redirect: 'primary.com', redirectStatusCode: 307 },
              outcome: 'unchanged',
            });
          });

          it('writes one error document when the redirect is rejected', async () => {
            const { domain, project } = useRedirect({
              reject: { code: 'bad_request', message: 'not on the project' },
            });

            const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
              throw new Error('exit');
            });
            try {
              await expect(
                run(domain.name, String(project.name))
              ).rejects.toThrow('exit');
              expect(exitSpy).toHaveBeenCalledWith(1);
            } finally {
              exitSpy.mockRestore();
            }
            expect(client.stdout.getFullOutput()).toEqual('');
            expect(readJsonError(client)).toMatchObject({
              status: 'error',
              reason: 'redirect_failed',
            });
          });
        });

        /** Runs as an agent with the redirect PATCH rejected; returns the payload. */
        async function runRejected(assigned: boolean, ...extra: string[]) {
          const { domain, project } = useRedirect({
            assigned,
            reject: {
              code: 'bad_request',
              message:
                'Unable to redirect to "elsewhere.com", because that domain is not added to the project.',
            },
          });
          client.setArgv(
            'domains',
            'add',
            domain.name,
            String(project.name),
            '--redirect',
            'elsewhere.com',
            ...extra,
            '--non-interactive'
          );
          client.nonInteractive = true;
          const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
            throw new Error('exit');
          }) as () => never);
          try {
            await expect(domains(client)).rejects.toThrow('exit');
            expect(exitSpy).toHaveBeenCalledWith(1);
            return {
              payload: JSON.parse(client.stdout.getFullOutput()),
              domain,
              project,
            };
          } finally {
            exitSpy.mockRestore();
            client.nonInteractive = false;
          }
        }

        it('reports a rejected redirect with the API reason, and a command that is safe to rerun', async () => {
          const { payload, domain, project } = await runRejected(
            false,
            '--redirect-status-code',
            '308'
          );

          expect(payload.reason).toBe('redirect_failed');
          expect(payload.message).toBe(
            `Added ${domain.name} to project ${project.name}, but couldn't redirect it to elsewhere.com. The API returned an error (bad_request).`
          );
          // The cause comes from the API, not a guess.
          expect(payload.data.apiMessage).toContain(
            'that domain is not added to the project'
          );
          expect(payload.next[1].command).toContain(
            `domains add ${domain.name} ${project.name} --redirect elsewhere.com --redirect-status-code 308`
          );
        });

        it("doesn't say it added a domain that was already on the project", async () => {
          const { payload, domain, project } = await runRejected(true);

          expect(payload.message).toBe(
            `Couldn't redirect ${domain.name} to elsewhere.com. The API returned an error (bad_request).`
          );
          // Without --redirect-status-code, a rerun keeps the current code too.
          expect(payload.next[1].command).toContain(
            `domains add ${domain.name} ${project.name} --redirect elsewhere.com`
          );
          expect(payload.next[1].command).not.toContain(
            '--redirect-status-code'
          );
        });

        it.each([
          {
            name: 'a status code without --redirect',
            args: ['--redirect-status-code', '301'],
            message: '--redirect-status-code needs --redirect',
          },
          {
            name: 'an unsupported status code',
            args: [
              '--redirect',
              'primary.com',
              '--redirect-status-code',
              '300',
            ],
            message: 'Use 301, 302, 307, or 308',
          },
          {
            name: 'a URL instead of a domain',
            args: ['--redirect', 'https://primary.com/path'],
            message: 'Invalid --redirect',
          },
        ])('rejects $name before sending anything', async ({
          args,
          message,
        }) => {
          useUser();
          const domain = useDomain();
          const { project } = useProject();
          let added = false;
          client.scenario.post(
            `/projects/${project.name}/alias`,
            (_req, res) => {
              added = true;
              res.json([{ domain: domain.name }]);
            }
          );
          client.setArgv(
            'domains',
            'add',
            domain.name,
            String(project.name),
            ...args
          );

          expect(await domains(client)).toEqual(2);
          expect(added).toBe(false);
          await expect(client.stderr).toOutput(message);
        });

        it('needs a project', async () => {
          useUser();
          client.setArgv(
            'domains',
            'add',
            'example.com',
            '--redirect',
            'primary.com'
          );

          expect(await domains(client)).toEqual(2);
          await expect(client.stderr).toOutput('--redirect needs a project');
        });
      });

      it('treats a domain already assigned to the same project as success', async () => {
        useUser();
        const domain = useDomain();
        const { project } = useProject();
        client.setArgv('domains', 'add', domain.name, String(project.name));
        client.scenario.post(`/projects/${project.name}/alias`, (_req, res) => {
          res.status(400).json({
            error: {
              code: 'ALIAS_DOMAIN_EXIST',
              message: `Cannot add ${domain.name} since it's already assigned to another project.`,
              project: { id: project.id, name: project.name },
            },
          });
        });
        client.scenario.get(`/:version/domains/${domain.name}`, (_req, res) => {
          res.json({ domain });
        });
        client.scenario.get(
          `/:version/domains/${domain.name}/config`,
          (_req, res) => {
            res.json({});
          }
        );
        const exitCode = await domains(client);
        expect(exitCode, 'exit code for "domains"').toEqual(0);

        await expect(client.stderr).toOutput(
          `Domain ${domain.name} is already assigned to project ${project.name}`
        );
      });

      it('treats a domain already on the project as success when the API omits the conflicting project', async () => {
        useUser();
        const domain = useDomain();
        const { project } = useProject();
        client.setArgv('domains', 'add', domain.name, String(project.name));
        client.scenario.post(`/projects/${project.name}/alias`, (_req, res) => {
          res.status(400).json({
            error: {
              code: 'ALIAS_DOMAIN_EXIST',
              message: `Cannot add ${domain.name} since it's already assigned to another project.`,
            },
          });
        });
        // The domain is in fact attached to the requested project.
        client.scenario.get(
          `/v9/projects/${project.name}/domains/${domain.name}`,
          (_req, res) => {
            res.json({
              name: domain.name,
              apexName: domain.name,
              projectId: project.id,
              verified: true,
            });
          }
        );
        client.scenario.get(`/:version/domains/${domain.name}`, (_req, res) => {
          res.json({ domain });
        });
        client.scenario.get(
          `/:version/domains/${domain.name}/config`,
          (_req, res) => {
            res.json({});
          }
        );
        const exitCode = await domains(client);
        expect(exitCode, 'exit code for "domains"').toEqual(0);

        await expect(client.stderr).toOutput(
          `Domain ${domain.name} is already assigned to project ${project.name}`
        );
      });

      it('scopes the alias mutation to the linked team, not the ambient team', async () => {
        // Directory linked to a project owned by team_linked, but the ambient
        // scope is a stale team. The alias mutation must be scoped to the
        // linked team so a same-name project in the stale team is not hit.
        useUser();
        useTeam('team_stale');
        useTeam('team_linked');
        const domain = useDomain();

        const cwd = setupTmpDir();
        client.cwd = cwd;
        await outputFile(
          join(cwd, '.vercel', 'project.json'),
          JSON.stringify({ projectId: 'prj_linked', orgId: 'team_linked' })
        );

        useProject({
          ...defaultProject,
          id: 'prj_linked',
          name: 'my-app',
          accountId: 'team_linked',
        });

        client.config.currentTeam = 'team_stale';
        client.setArgv('domains', 'add', domain.name, 'my-app');

        let aliasTeamId: string | undefined;
        client.scenario.post('/projects/:idOrName/alias', (req, res) => {
          aliasTeamId =
            typeof req.query.teamId === 'string' ? req.query.teamId : undefined;
          res.json([{ domain: domain.name }]);
        });
        client.scenario.get(
          `/:version/domains/${domain.name}/config`,
          (_req, res) => {
            res.json({});
          }
        );

        const exitCode = await domains(client);
        expect(exitCode, 'exit code for "domains"').toEqual(0);

        // Fixed behavior: the alias mutation is sent under the linked team, so
        // it can never resolve `my-app` in the stale ambient team.
        expect(aliasTeamId).toEqual('team_linked');
      });

      describe('--force', () => {
        const previousProjectId = 'prj_previous';

        /**
         * A domain on another project in the team. The first add is refused
         * because the domain is there; the move goes through `move`.
         */
        function setupMove({
          projectDomain = {},
          move,
        }: {
          projectDomain?: Record<string, unknown>;
          move?: (res: import('express').Response) => void;
        } = {}) {
          useUser();
          const domain = useDomain();
          const { project } = useProject();
          let posts = 0;
          client.scenario.post(
            `/projects/${project.name}/alias`,
            (_req, res) => {
              posts++;
              res.status(400).json({
                error: {
                  code: 'ALIAS_DOMAIN_EXIST',
                  message: `Cannot add ${domain.name} since it's already assigned to another project.`,
                },
              });
            }
          );
          client.scenario.get(
            `/v9/projects/${project.name}/domains/${domain.name}`,
            (_req, res) => {
              res
                .status(404)
                .json({ error: { code: 'not_found', message: 'Not found' } });
            }
          );
          client.scenario.get(
            `/project-domains/${domain.name}`,
            (_req, res) => {
              res.json({
                name: domain.name,
                apexName: domain.name,
                projectId: previousProjectId,
                verified: true,
                ...projectDomain,
              });
            }
          );
          const moves: unknown[] = [];
          client.scenario.post(
            `/v1/projects/${previousProjectId}/domains/${domain.name}/move`,
            (req, res) => {
              moves.push(req.body);
              if (move) return move(res);
              res.json({
                name: domain.name,
                apexName: domain.name,
                projectId: project.id,
                verified: true,
              });
            }
          );
          let removals = 0;
          client.scenario.delete(
            `/projects/${previousProjectId}/alias`,
            (_req, res) => {
              removals++;
              res.json([]);
            }
          );
          client.scenario.get(
            `/:version/domains/${domain.name}`,
            (_req, res) => {
              res.json({ domain });
            }
          );
          client.scenario.get(
            `/:version/domains/${domain.name}/config`,
            (_req, res) => {
              res.json({});
            }
          );
          return {
            domain: domain.name,
            project: { id: String(project.id), name: String(project.name) },
            moves,
            removals: () => removals,
            posts: () => posts,
          };
        }

        function asAgent() {
          client.isAgent = true;
          client.nonInteractive = true;
        }

        function asScript() {
          client.stdin.isTTY = false;
        }

        it('asks a person, then moves the domain in one request', async () => {
          const { domain, project, moves, removals } = setupMove({
            projectDomain: { gitBranch: 'staging' },
          });
          client.setArgv('domains', 'add', domain, project.name, '--force');
          const exitCode = domains(client);

          await expect(client.stderr).toOutput(
            `Move the domain ${domain}? (y/N)`
          );
          const preview = client.stderr.getFullOutput();
          expect(preview).toContain(
            `Moves ${domain} from project ${previousProjectId} to project ${project.name}.`
          );
          expect(preview).toContain(
            `Domains on ${previousProjectId} that redirect to it move with it.`
          );
          expect(preview).toContain('Clears its Git branch staging.');
          client.stdin.write('y\n');

          expect(await exitCode).toEqual(0);
          expect(moves).toEqual([{ projectId: project.id }]);
          expect(removals()).toEqual(0);
          const text = client.stderr.getFullOutput();
          expect(text).toContain(
            `Domain ${domain} added to project ${project.name}.`
          );
          expect(text).toMatch(new RegExp(`Previous\\s+${previousProjectId}`));
          expect(text).not.toContain('unassigned');
          expect(text).not.toContain('Removed the previous project assignment');
        });

        it('moves nothing when a person answers no', async () => {
          const { domain, project, moves, removals } = setupMove();
          client.setArgv('domains', 'add', domain, project.name, '--force');
          const exitCode = domains(client);

          await expect(client.stderr).toOutput(
            `Move the domain ${domain}? (y/N)`
          );
          client.stdin.write('n\n');

          expect(await exitCode).toEqual(130);
          expect(moves).toEqual([]);
          expect(removals()).toEqual(0);
        });

        it('stops an agent without --confirm-name, with what the move does and the command to run', async () => {
          const { domain, project, moves, removals } = setupMove();
          asAgent();
          client.setArgv('domains', 'add', domain, project.name, '--force');

          expect(await domains(client)).toEqual(2);
          expect(moves).toEqual([]);
          expect(removals()).toEqual(0);
          const payload = JSON.parse(client.stdout.getFullOutput());
          expect(payload).toMatchObject({
            status: 'action_required',
            reason: 'confirmation_required',
            userActionRequired: true,
            data: {
              consequence: 'destructive',
              noun: 'domain',
              target: domain,
              effects: [
                `Moves ${domain} from project ${previousProjectId} to project ${project.name}.`,
                `Domains on ${previousProjectId} that redirect to it move with it.`,
              ],
            },
            next: [
              {
                command: `vercel domains add ${domain} ${project.name} --force --confirm-name ${domain}`,
              },
            ],
          });
        });

        it('moves for an agent with --confirm-name, with argv on every next step of the JSON result', async () => {
          const { domain, project, moves, removals } = setupMove();
          asAgent();
          client.setArgv(
            'domains',
            'add',
            domain,
            project.name,
            '--force',
            '--confirm-name',
            domain,
            '--json'
          );

          expect(await domains(client)).toEqual(0);
          expect(moves).toEqual([{ projectId: project.id }]);
          expect(removals()).toEqual(0);
          const result = readJsonResult(client);
          expect(result).toMatchObject({
            domain: { name: domain, project: project.name },
            outcome: 'added',
            previousProjectId,
          });
          expect(result.warnings).toBeUndefined();
          for (const step of result.next) {
            expect(step.argv[0]).toEqual('vercel');
          }
        });

        it('moves for a script without a terminal, with a warning that it will need --confirm-name', async () => {
          const { domain, project, moves, removals } = setupMove();
          asScript();
          client.setArgv('domains', 'add', domain, project.name, '--force');

          expect(await domains(client)).toEqual(0);
          expect(moves).toEqual([{ projectId: project.id }]);
          expect(removals()).toEqual(0);
          expect(client.stderr.getFullOutput()).toContain(
            `will need --confirm-name in a future major version. Add --confirm-name ${domain} to keep this working.`
          );
        });

        it('puts the warning for a script in the JSON result', async () => {
          const { domain, project } = setupMove();
          asScript();
          client.setArgv(
            'domains',
            'add',
            domain,
            project.name,
            '--force',
            '--json'
          );

          expect(await domains(client)).toEqual(0);
          const result = readJsonResult(client);
          expect(result.previousProjectId).toEqual(previousProjectId);
          expect(result.warnings).toEqual([
            expect.objectContaining({ reason: 'deprecated' }),
          ]);
        });

        it('moves nothing when --confirm-name names another domain', async () => {
          const { domain, project, moves } = setupMove();
          asScript();
          client.setArgv(
            'domains',
            'add',
            domain,
            project.name,
            '--force',
            '--confirm-name',
            'other.com'
          );

          expect(await domains(client)).toEqual(2);
          expect(moves).toEqual([]);
        });

        it.each([
          {
            name: 'permission',
            status: 403,
            code: 'forbidden',
            headline: `You don't have permission to move `,
          },
          {
            name: 'failed production deployment',
            status: 400,
            code: 'latest_production_deployment_error',
            headline: `Can't move `,
          },
        ])('reports a refused move ($name) as nothing changed', async ({
          status,
          code,
          headline,
        }) => {
          const { domain, project, moves, removals, posts } = setupMove({
            move: res => {
              res.status(status).json({
                error: { code, message: 'The API said no.\u001b[31m' },
              });
            },
          });
          asScript();
          client.setArgv('domains', 'add', domain, project.name, '--force');

          expect(await domains(client)).toEqual(1);
          expect(moves).toHaveLength(1);
          expect(removals()).toEqual(0);
          expect(posts()).toEqual(1);
          const text = client.stderr.getFullOutput();
          expect(text).toContain(
            `${chars.fatal} ${headline}${domain} to project ${project.name}`
          );
          expect(text).toContain('  Vercel API: The API said no.\n');
          expect(text).toContain('Nothing was changed.');
          expect(text).not.toContain('Removed the previous project assignment');
          if (code === 'latest_production_deployment_error') {
            expect(text).toContain(`Its latest production deployment failed.`);
            expect(text).toContain(
              `vercel domains add ${domain} ${project.name} --force`
            );
          }
        });

        it('names only the domain when the move finds no domain to move', async () => {
          const { domain, project, removals } = setupMove({
            move: res => {
              res.status(404).json({
                error: { code: 'not_found', message: 'Not found' },
              });
            },
          });
          asScript();
          client.setArgv('domains', 'add', domain, project.name, '--force');

          expect(await domains(client)).toEqual(1);
          expect(removals()).toEqual(0);
          const text = client.stderr.getFullOutput();
          expect(text).toContain(`Couldn't find ${domain}.`);
          expect(text).not.toContain(`Couldn't find ${domain} to project`);
        });

        it('names the previous project when the lookup finds it', async () => {
          const { domain, project } = setupMove();
          client.scenario.get(
            `/v9/projects/${previousProjectId}`,
            (_req, res) => {
              res.json({ id: previousProjectId, name: 'old-site' });
            }
          );
          client.setArgv('domains', 'add', domain, project.name, '--force');
          const exitCode = domains(client);

          await expect(client.stderr).toOutput(
            `Moves ${domain} from project old-site to project ${project.name}.`
          );
          client.stdin.write('y\n');
          expect(await exitCode).toEqual(0);
          expect(client.stderr.getFullOutput()).toMatch(/Previous\s+old-site/);
        });

        it('writes one error document for a refused move with --json', async () => {
          const { domain, project, removals } = setupMove({
            move: res => {
              res.status(400).json({
                error: {
                  code: 'latest_production_deployment_error',
                  message: 'Deployment errored.',
                },
              });
            },
          });
          asAgent();
          client.setArgv(
            'domains',
            'add',
            domain,
            project.name,
            '--force',
            '--confirm-name',
            domain,
            '--json'
          );

          expect(await domains(client)).toEqual(1);
          expect(removals()).toEqual(0);
          const error = readJsonError(client);
          expect(error).toMatchObject({
            status: 'error',
            reason: 'conflict',
            message: `Can't move ${domain} to project ${project.name}. Its latest production deployment failed.`,
            retryable: false,
            data: {
              remote: 'none',
              previousProjectId,
              remoteMessage: 'Deployment errored.',
            },
            next: [
              {
                argv: [
                  'vercel',
                  'domains',
                  'add',
                  domain,
                  project.name,
                  '--force',
                ],
              },
            ],
          });
        });

        it('reports an unknown outcome when the move request fails without an answer', async () => {
          const { domain, project, removals } = setupMove({
            move: res => {
              res.status(500).json({
                error: { code: 'internal', message: 'Boom' },
              });
            },
          });
          asScript();
          client.setArgv('domains', 'add', domain, project.name, '--force');

          expect(await domains(client)).toEqual(1);
          expect(removals()).toEqual(0);
          const text = client.stderr.getFullOutput();
          expect(text).toContain(
            `Can't confirm whether the request to move ${domain} to project ${project.name} finished.`
          );
          expect(text).toContain(`vercel domains inspect ${domain}`);
          expect(text).not.toContain('Nothing was changed.');
        });

        it("doesn't retry the move, so a lost answer never reads as nothing changed", async () => {
          const { domain, project } = setupMove();
          // The mock client turns off retries for any request that doesn't
          // set them, so record what the command itself asked for
          const fetch = client.fetch.bind(client);
          const asked: unknown[] = [];
          vi.spyOn(client, 'fetch').mockImplementation((url, opts = {}) => {
            if (url.endsWith('/move')) asked.push(opts.retry);
            return fetch(url, opts);
          });
          asScript();
          client.setArgv('domains', 'add', domain, project.name, '--force');

          expect(await domains(client)).toEqual(0);
          expect(asked).toEqual([{ retries: 0 }]);
        });

        it('fails before asking when the domain is itself a redirect, and names the domain to move instead', async () => {
          const { domain, project, moves, removals } = setupMove({
            projectDomain: { redirect: 'www.example.com' },
          });
          client.setArgv('domains', 'add', domain, project.name, '--force');

          expect(await domains(client)).toEqual(1);
          expect(moves).toEqual([]);
          expect(removals()).toEqual(0);
          const text = client.stderr.getFullOutput();
          expect(text).toContain(
            `${chars.fatal} Can't move ${domain} to project ${project.name}. It redirects to www.example.com.`
          );
          expect(text).toContain(
            `vercel domains add www.example.com ${project.name} --force`
          );
          expect(text).not.toContain('(y/N)');
        });

        it('keeps a redirect target that is not a domain name out of the suggestion', async () => {
          const { domain, project } = setupMove({
            projectDomain: { redirect: 'evil.com; rm -rf ~' },
          });
          asAgent();
          client.setArgv('domains', 'add', domain, project.name, '--force');

          expect(await domains(client)).toEqual(1);
          const payload = JSON.parse(client.stdout.getFullOutput());
          expect(payload.message).toContain('It redirects to another domain.');
          expect(payload.next[0].argv).toContain('<DOMAIN>');
          expect(JSON.stringify(payload)).not.toContain('rm -rf');
        });

        it('tracks telemetry data', async () => {
          useUser();
          const domain = useDomain();
          const { project } = useProject();
          client.setArgv(
            'domains',
            'add',
            '--force',
            domain.name,
            String(project.name)
          );
          client.scenario.post(
            `/projects/${project.name}/alias`,
            (_req, res) => {
              res.json([{ domain: domain.name }]);
            }
          );
          client.scenario.get(
            `/:version/domains/${domain.name}`,
            (_req, res) => {
              res.json({});
            }
          );
          client.scenario.get(
            `/:version/domains/${domain.name}/config`,
            (_req, res) => {
              res.json({});
            }
          );
          const exitCode = await domains(client);
          expect(exitCode, 'exit code for "domains"').toEqual(0);

          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            {
              key: 'subcommand:add',
              value: 'add',
            },
            {
              key: 'flag:force',
              value: 'TRUE',
            },
            {
              key: 'argument:domain',
              value: '[REDACTED]',
            },
            {
              key: 'argument:project',
              value: '[REDACTED]',
            },
          ]);
        });
      });
    });

    describe('--json', () => {
      it('returns a domain added to the team', async () => {
        useUser();
        const domain = useDomain();
        client.scenario.post('/v7/domains', (_req, res) => {
          res.json({ domain });
        });
        client.setArgv('domains', 'add', domain.name, '--json');

        expect(await domains(client)).toEqual(0);
        const result = readJsonResult(client);
        expect(result).toMatchObject({
          domain: { id: domain.id, name: domain.name, project: null },
          outcome: 'added',
        });
        expect(
          result.next.map((step: { argv: string[] }) => step.argv)
        ).toEqual([
          ['vercel', 'domains', 'add', domain.name, '<PROJECT>'],
          ['vercel', 'domains', 'inspect', domain.name],
        ]);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:add', value: 'add' },
          { key: 'flag:json', value: 'TRUE' },
          { key: 'argument:domain', value: '[REDACTED]' },
          { key: 'output:domain-id', value: domain.id },
        ]);
      });

      it('writes a failed add to stderr', async () => {
        useUser();
        const domain = useDomain();
        client.scenario.post('/v7/domains', (_req, res) => {
          res.status(400).json({
            error: { code: 'invalid_name', message: 'Invalid domain name' },
          });
        });
        client.setArgv('domains', 'add', domain.name, '--json');
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        await expect(domains(client)).rejects.toThrow('exit');
        exitSpy.mockRestore();

        expect(readJsonError(client)).toMatchObject({
          status: 'error',
          reason: 'invalid_domain',
        });
      });
    });

    describe('non-interactive mode', () => {
      it('emits a structured success payload with next when adding to a team', async () => {
        useUser();
        const domain = useDomain();
        const exitSpy = vi
          .spyOn(process, 'exit')
          .mockImplementation((() => undefined) as never);
        client.nonInteractive = true;
        client.setArgv('domains', 'add', domain.name, '--non-interactive');
        client.scenario.post('/v7/domains', (_req, res) => {
          res.json({ domain });
        });

        await domains(client);

        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload.status).toBe('success');
        expect(payload.reason).toBe('domain_added');
        const commands = (payload.next ?? []).map(
          (n: { command: string }) => n.command
        );
        expect(
          commands.some((c: string) =>
            c.includes(`domains add ${domain.name} <project>`)
          )
        ).toBe(true);
        expect(exitSpy).toHaveBeenCalledWith(0);

        exitSpy.mockRestore();
        client.nonInteractive = false;
      });

      it('emits a structured success payload pointing to verify when adding to a project', async () => {
        useUser();
        const domain = useDomain();
        const { project } = useProject();
        const exitSpy = vi
          .spyOn(process, 'exit')
          .mockImplementation((() => undefined) as never);
        client.nonInteractive = true;
        client.setArgv(
          'domains',
          'add',
          domain.name,
          String(project.name),
          '--non-interactive'
        );
        client.scenario.post(`/projects/${project.name}/alias`, (_req, res) => {
          res.json([{ domain: domain.name }]);
        });
        // Reached only because the test mocks process.exit to a no-op; in real
        // runtime outputAgentSuccess exits before this is called.
        client.scenario.get(
          `/:version/domains/${domain.name}/config`,
          (_req, res) => {
            res.json({});
          }
        );

        await domains(client);

        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload.status).toBe('success');
        expect(payload.reason).toBe('domain_added');
        const commands = (payload.next ?? []).map(
          (n: { command: string }) => n.command
        );
        expect(
          commands.some((c: string) =>
            c.includes(`domains verify ${domain.name}`)
          )
        ).toBe(true);
        expect(exitSpy).toHaveBeenCalledWith(0);

        exitSpy.mockRestore();
        client.nonInteractive = false;
      });
    });
  });
});
