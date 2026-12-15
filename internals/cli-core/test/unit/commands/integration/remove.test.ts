import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import integrationCommand from '../../../../src/commands/integration';
import { client } from '../../../mocks/client';
import { useConfiguration, useResources } from '../../../mocks/integration';
import { type Team, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

describe('integration', () => {
  describe('remove', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    describe('happy path', () => {
      let team: Team;
      beforeEach(() => {
        useUser();
        const teams = useTeams('team_dummy');
        team = Array.isArray(teams) ? teams[0] : teams.teams[0];
        client.config.currentTeam = team.id;
        useResources();
      });

      it('removes an integration with no resources', async () => {
        useConfiguration();
        mockDeleteIntegration();
        const integration = 'acme-no-projects';

        client.setArgv('integration', 'remove', integration);
        const exitCodePromise = integrationCommand(client);

        await expect(client.stderr).toOutput('Retrieving integration…');

        await expect(client.stderr).toOutput(
          `Removes integration ${integration} from team ${team.slug}.`
        );
        await expect(client.stderr).toOutput(
          `? Remove integration ${integration}? (y/N)`
        );
        client.stdin.write('y\n');

        await expect(client.stderr).toOutput('Removing integration…');
        await expect(client.stderr).toOutput(
          `${integration} successfully removed.`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('removes an integration with no resources skipping confirmations using the `--yes` flag', async () => {
        useConfiguration();
        mockDeleteIntegration();
        const integration = 'acme-no-projects';

        client.setArgv('integration', 'remove', integration, '--yes');
        const exitCodePromise = integrationCommand(client);

        await expect(client.stderr).toOutput('Retrieving integration…');
        await expect(client.stderr).toOutput('Removing integration…');
        await expect(client.stderr).toOutput(
          `> Success! ${integration} successfully removed.`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('removes an integration when invoked as rm', async () => {
        useConfiguration();
        mockDeleteIntegration();
        const integration = 'acme-no-projects';

        client.setArgv(
          'integration',
          'rm',
          integration,
          '--confirm-name',
          integration
        );
        const exitCodePromise = integrationCommand(client);

        await expect(client.stderr).toOutput(
          `> Success! ${integration} successfully removed.`
        );
        await expect(exitCodePromise).resolves.toEqual(0);
        expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
      });

      it('parses slug when global flags are before the integration subcommand', async () => {
        useConfiguration();
        mockDeleteIntegration();
        const integration = 'acme-no-projects';

        client.setArgv(
          '--cwd',
          '/tmp/proj',
          '--non-interactive',
          'integration',
          'remove',
          integration,
          '--yes'
        );
        const exitCode = await integrationCommand(client);
        expect(exitCode).toBe(0);
        await expect(client.stderr).toOutput('Removing integration…');
      });

      it('exits gracefully when cancelling during confirmation for removing an integration', async () => {
        useConfiguration();
        const integration = 'acme-no-projects';

        client.setArgv('integration', 'remove', integration);
        const exitCodePromise = integrationCommand(client);

        await expect(client.stderr).toOutput('Retrieving integration…');

        await expect(client.stderr).toOutput(
          `? Remove integration ${integration}? (y/N)`
        );
        client.stdin.write('n\n');
        await expect(client.stderr).toOutput('Canceled');

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('exits gracefully when no integration is found', async () => {
        useConfiguration();
        const integration = 'acme-no-results';

        client.setArgv('integration', 'remove', integration);
        const exitCodePromise = integrationCommand(client);

        await expect(client.stderr).toOutput('Retrieving integration…');
        await expect(client.stderr).toOutput(
          `No integration ${integration} found.`
        );

        await expect(exitCodePromise).resolves.toEqual(1);
      });
    });

    describe('without currentTeam (defaultTeamId fallback)', () => {
      it('finds integration when currentTeam is not set', async () => {
        useUser({
          version: 'northstar',
          defaultTeamId: 'team_dummy',
        });
        useTeams('team_dummy');
        // Explicitly do NOT set client.config.currentTeam
        useResources();

        // Mock that validates teamId is present in the request
        client.scenario.get(
          '/:version/integrations/configurations',
          (req, res) => {
            const { teamId, integrationIdOrSlug } = req.query;
            if (!teamId) {
              res.status(400).json({ error: 'teamId is required' });
              return;
            }
            if (integrationIdOrSlug === 'acme') {
              res.json([
                {
                  id: 'acme-1',
                  integrationId: 'acme',
                  ownerId: 'team_dummy',
                  slug: 'acme',
                  teamId: 'team_dummy',
                  userId: 'user_dummy',
                  scopes: ['read-write:integration-resource'],
                  source: 'marketplace',
                  installationType: 'marketplace',
                  projects: [],
                },
              ]);
            } else {
              res.json([]);
            }
          }
        );
        mockDeleteIntegration();

        client.setArgv('integration', 'remove', 'acme', '--yes');
        const exitCodePromise = integrationCommand(client);

        await expect(client.stderr).toOutput('Retrieving integration…');
        await expect(client.stderr).toOutput(
          `> Success! acme successfully removed.`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });
    });

    describe('--format=json', () => {
      let team: Team;
      beforeEach(() => {
        useUser();
        const teams = useTeams('team_dummy');
        team = Array.isArray(teams) ? teams[0] : teams.teams[0];
        client.config.currentTeam = team.id;
        useResources();
      });

      it('returns JSON output when removing an integration with --yes', async () => {
        useConfiguration();
        mockDeleteIntegration();
        const integration = 'acme-no-projects';

        client.setArgv(
          'integration',
          'remove',
          integration,
          '--yes',
          '--format=json'
        );
        const exitCode = await integrationCommand(client);
        expect(exitCode).toEqual(0);

        const jsonOutput = JSON.parse(client.stdout.getFullOutput());
        expect(jsonOutput).toEqual({
          integration,
          removed: true,
          warnings: [
            {
              reason: 'deprecated',
              message: `--yes is deprecated for this command. Use --confirm-name ${integration}.`,
            },
          ],
        });
      });

      it('should error when --format=json is used without an approval', async () => {
        const integration = 'acme-no-projects';

        client.setArgv('integration', 'remove', integration, '--format=json');
        const exitCode = await integrationCommand(client);
        expect(exitCode).toEqual(2);
        await expect(client.stderr).toOutput(
          'Error: --json requires --confirm-name to skip confirmation prompts'
        );
      });

      it('returns JSON output with --confirm-name', async () => {
        useConfiguration();
        mockDeleteIntegration();
        const integration = 'acme-no-projects';

        client.setArgv(
          'integration',
          'remove',
          integration,
          '--confirm-name',
          integration,
          '--format=json'
        );
        expect(await integrationCommand(client)).toEqual(0);
        expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
          integration,
          removed: true,
        });
      });

      it('should track --format option in telemetry', async () => {
        useConfiguration();
        mockDeleteIntegration();
        const integration = 'acme-no-projects';

        client.setArgv(
          'integration',
          'remove',
          integration,
          '--yes',
          '--format=json'
        );
        const exitCode = await integrationCommand(client);
        expect(exitCode).toEqual(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'subcommand:remove',
            value: 'remove',
          },
          {
            key: 'flag:yes',
            value: 'TRUE',
          },
          {
            key: 'option:format',
            value: 'json',
          },
          {
            key: 'argument:integration',
            value: integration,
          },
          {
            key: 'approval',
            value: 'destructive:yes',
          },
        ]);
      });

      it('should error with an invalid format value', async () => {
        client.setArgv(
          'integration',
          'remove',
          'acme',
          '--yes',
          '--format=xml'
        );
        const exitCode = await integrationCommand(client);
        expect(exitCode).toEqual(2);
        await expect(client.stderr).toOutput(
          'Error: Invalid output format: "xml"'
        );
      });
    });

    describe('approval', () => {
      const integration = 'acme-no-projects';
      let removed: string[];
      let team: Team;

      beforeEach(() => {
        removed = [];
        useUser();
        const teams = useTeams('team_dummy');
        team = Array.isArray(teams) ? teams[0] : teams.teams[0];
        client.config.currentTeam = team.id;
        useResources();
        useConfiguration();
        client.scenario.post(
          '/:version/integrations/installations/:integrationIdOrSlug/uninstall',
          (req, res) => {
            removed.push(req.params.integrationIdOrSlug);
            res.sendStatus(200);
          }
        );
      });

      it('needs approval without a terminal, with exit 1 and no JSON as before', async () => {
        client.stdin.isTTY = false;
        client.setArgv('integration', 'remove', integration);

        expect(await integrationCommand(client)).toEqual(1);
        expect(removed).toEqual([]);
        expect(client.stdout.getFullOutput()).toEqual('');
        expect(client.stderr.getFullOutput()).toContain(
          `integration remove ${integration} --confirm-name ${integration}`
        );
      });

      it('keeps --yes working for scripts, with a deprecation warning', async () => {
        client.stdin.isTTY = false;
        client.setArgv('integration', 'remove', integration, '--yes');

        expect(await integrationCommand(client)).toEqual(0);
        expect(removed).toHaveLength(1);
        expect(client.stderr.getFullOutput()).toContain(
          `--yes is deprecated for this command. Use --confirm-name ${integration}.`
        );
      });

      it.each([
        [[]],
        [['--yes']],
      ])('stops an agent passing %j, naming the command to run', async flags => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('integration', 'remove', integration, ...flags);

        expect(await integrationCommand(client)).toEqual(2);
        expect(removed).toEqual([]);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
          data: {
            consequence: 'destructive',
            kind: 'remove',
            noun: 'integration',
            target: integration,
            effects: [
              `Removes integration ${integration} from team ${team.slug}.`,
              'Its access to the team ends.',
            ],
          },
          next: [
            {
              command: `vercel integration remove ${integration} --confirm-name ${integration}`,
            },
          ],
        });
      });

      it('removes the integration for an agent with --confirm-name', async () => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration',
          'remove',
          integration,
          '--confirm-name',
          integration
        );

        expect(await integrationCommand(client)).toEqual(0);
        expect(removed).toHaveLength(1);
      });

      it('removes nothing when --confirm-name names another integration', async () => {
        client.setArgv(
          'integration',
          'remove',
          integration,
          '--confirm-name',
          'other'
        );

        expect(await integrationCommand(client)).toEqual(2);
        expect(removed).toEqual([]);
        expect(client.stderr.getFullOutput()).toContain(
          `--confirm-name is "other", not the integration slug "${integration}". Nothing was changed.`
        );
      });

      it('checks the integration exists before asking for approval', async () => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('integration', 'remove', 'acme-no-results');

        expect(await integrationCommand(client)).toEqual(1);
        expect(client.stdout.getFullOutput()).not.toContain(
          'confirmation_required'
        );
      });

      it('tracks the approval and redacts --confirm-name', async () => {
        client.setArgv(
          'integration',
          'remove',
          integration,
          '--confirm-name',
          integration
        );

        expect(await integrationCommand(client)).toEqual(0);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:remove', value: 'remove' },
          { key: 'option:confirm-name', value: '[REDACTED]' },
          { key: 'argument:integration', value: integration },
          { key: 'approval', value: 'destructive:approved' },
        ]);
      });
    });

    describe('errors', () => {
      describe('without team', () => {
        it('should error when there is no team', async () => {
          useUser();
          client.setArgv('integration', 'remove', 'acme');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integrationCommand"').toEqual(1);
          await expect(client.stderr).toOutput('Error: Team not found.');
        });
      });

      describe('with team', () => {
        let team: Team;
        beforeEach(() => {
          useUser();
          const teams = useTeams('team_dummy');
          team = Array.isArray(teams) ? teams[0] : teams.teams[0];
          client.config.currentTeam = team.id;
          useResources();
        });

        it('should error when no arguments passed', async () => {
          client.setArgv('integration', 'remove');
          const exitCodePromise = integrationCommand(client);
          await expect(client.stderr).toOutput(
            'Error: You must specify an integration. See `--help` for details.'
          );
          await expect(exitCodePromise).resolves.toEqual(2);
        });

        it('writes structured JSON when non-interactive and integration slug is missing', async () => {
          vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
            throw new Error(`exit:${code ?? 0}`);
          }) as () => never);
          client.nonInteractive = true;
          client.setArgv(
            'integration',
            'remove',
            '--non-interactive',
            '--cwd',
            '/tmp/example'
          );
          await expect(integrationCommand(client)).rejects.toThrow('exit:2');
          const payload = JSON.parse(client.stdout.getFullOutput().trim());
          expect(payload).toMatchObject({
            status: 'error',
            reason: 'missing_arguments',
          });
          expect(payload.message).toMatch(/specify an integration/i);
          expect(payload.next?.[0]?.command).toBe(
            'vercel --non-interactive --cwd /tmp/example integration installations'
          );
          expect(payload.next?.[1]?.command).toBe(
            'vercel --non-interactive --cwd /tmp/example integration remove <slug>'
          );
        });

        it('should error when more arguments than a single integration are passed', async () => {
          client.setArgv('integration', 'remove', 'a', 'b');
          const exitCodePromise = integrationCommand(client);
          await expect(client.stderr).toOutput(
            'Cannot specify more than one integration at a time.'
          );
          await expect(exitCodePromise).resolves.toEqual(2);
        });

        it('should error when attempting to remove an integration with resources', async () => {
          useConfiguration();
          const integration = 'acme-no-projects';
          const errorOptions = {
            errorStatus: 403,
            errorMessage: 'Cannot uninstall integration with resources',
          };
          mockDeleteIntegration(errorOptions);

          client.setArgv('integration', 'remove', integration);
          const exitCodePromise = integrationCommand(client);

          await expect(client.stderr).toOutput('Retrieving integration…');
          await expect(client.stderr).toOutput(
            `? Remove integration ${integration}? (y/N)`
          );
          client.stdin.write('y\n');

          await expect(client.stderr).toOutput('Removing integration…');

          await expect(client.stderr).toOutput(
            `Cannot remove ${integration} because it still has resources.`
          );
          await expect(client.stderr).toOutput(
            'Resources that must be removed first:'
          );
          await expect(client.stderr).toOutput('store-acme-other-project');
          await expect(client.stderr).toOutput('store-acme-no-projects');
          await expect(client.stderr).toOutput(
            `integration remove ${integration}`
          );

          await expect(exitCodePromise).resolves.toEqual(1);
        });

        it('should return structured JSON when removing integration with resources and --format=json', async () => {
          useConfiguration();
          const integration = 'acme-no-projects';
          const errorOptions = {
            errorStatus: 403,
            errorMessage: 'Cannot uninstall integration with resources',
          };
          mockDeleteIntegration(errorOptions);

          client.setArgv(
            'integration',
            'remove',
            integration,
            '--yes',
            '--format=json'
          );
          const exitCode = await integrationCommand(client);
          expect(exitCode).toEqual(1);

          const jsonOutput = JSON.parse(client.stdout.getFullOutput());
          expect(jsonOutput.status).toEqual('error');
          expect(jsonOutput.reason).toEqual('has_resources');
          expect(jsonOutput.integration).toEqual(integration);
          expect(jsonOutput.removed).toEqual(false);
          expect(jsonOutput.error).toEqual('has_resources');
          expect(jsonOutput.hint).toMatch(/user approval|--disconnect-all/i);
          expect(jsonOutput.resources).toEqual(
            expect.arrayContaining([
              'store-acme-other-project',
              'store-acme-no-projects',
            ])
          );
          expect(jsonOutput.next).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                command: expect.stringContaining(
                  'integration resource delete store_2 --disconnect-all --json'
                ),
                when: expect.stringMatching(/store-acme-other-project/),
              }),
              expect.objectContaining({
                command: expect.stringContaining(
                  'integration resource delete store_4 --disconnect-all --json'
                ),
                when: expect.stringMatching(/store-acme-no-projects/),
              }),
            ])
          );
          expect(jsonOutput.retry).toEqual(
            expect.stringContaining(`integration remove ${integration} --json`)
          );
          expect(JSON.stringify(jsonOutput.next)).not.toContain('--yes');
          expect(jsonOutput.retry).not.toContain('--yes');
        });

        it('prints structured JSON in non-interactive mode when integration still has resources', async () => {
          useConfiguration();
          const integration = 'acme-no-projects';
          const errorOptions = {
            errorStatus: 403,
            errorMessage: 'Cannot uninstall integration with resources',
          };
          mockDeleteIntegration(errorOptions);

          client.setArgv(
            '--cwd',
            '/tmp/neon-proj',
            '--non-interactive',
            'integration',
            'remove',
            integration,
            '--yes'
          );
          const exitCode = await integrationCommand(client);
          expect(exitCode).toEqual(1);

          const jsonOutput = JSON.parse(client.stdout.getFullOutput().trim());
          expect(jsonOutput.status).toEqual('error');
          expect(jsonOutput.reason).toEqual('has_resources');
          expect(jsonOutput.resources).toEqual(
            expect.arrayContaining(['store-acme-other-project'])
          );
          expect(jsonOutput.next?.[0]?.command).toContain(
            '--cwd /tmp/neon-proj'
          );
          expect(jsonOutput.next?.[0]?.command).toContain('--non-interactive');
          expect(jsonOutput.retry).toContain('--cwd /tmp/neon-proj');
          expect(jsonOutput.retry).toContain(
            `integration remove ${integration}`
          );
          expect(jsonOutput.retry).not.toContain('--json');
          expect(jsonOutput.retry).not.toContain('--yes');
          expect(jsonOutput.next?.[0]?.command).not.toContain('--yes');
        });

        it('should show agent approval warning when removing integration with resources as agent', async () => {
          useConfiguration();
          const integration = 'acme-no-projects';
          const errorOptions = {
            errorStatus: 403,
            errorMessage: 'Cannot uninstall integration with resources',
          };
          mockDeleteIntegration(errorOptions);

          client.isAgent = true;
          client.setArgv(
            'integration',
            'remove',
            integration,
            '--confirm-name',
            integration
          );
          const exitCodePromise = integrationCommand(client);

          await expect(client.stderr).toOutput(
            `Cannot remove ${integration} because it still has resources.`
          );
          await expect(client.stderr).toOutput(
            'AGENT: You must get user approval before running any resource removal commands.'
          );
          await expect(client.stderr).toOutput(
            `integration remove ${integration}`
          );

          await expect(exitCodePromise).resolves.toEqual(1);
        });
      });

      describe('with a provider-named resource', () => {
        beforeEach(() => {
          useUser();
          const teams = useTeams('team_dummy');
          const team = Array.isArray(teams) ? teams[0] : teams.teams[0];
          client.config.currentTeam = team.id;
          // Providers and collaborators choose resource names.
          client.scenario.get('/:version/storage/stores', (_req, res) => {
            res.json({
              stores: [{ id: 'store_provider', name: 'db;touch /tmp/pwned' }],
            });
          });
        });

        it('names the resource by its ID in suggested delete commands', async () => {
          useConfiguration();
          mockDeleteIntegration({
            errorStatus: 403,
            errorMessage: 'Cannot uninstall integration with resources',
          });

          client.setArgv(
            'integration',
            'remove',
            'acme-no-projects',
            '--yes',
            '--format=json'
          );
          expect(await integrationCommand(client)).toEqual(1);

          const jsonOutput = JSON.parse(client.stdout.getFullOutput());
          expect(jsonOutput.next[0].command).toContain(
            'integration resource delete store_provider --disconnect-all --json'
          );
          expect(JSON.stringify(jsonOutput.next)).not.toContain('touch');
        });
      });
    });
  });
});

function mockDeleteIntegration(options?: {
  errorStatus: number;
  errorMessage: string;
}): void {
  client.scenario.post(
    '/:version/integrations/installations/:integrationIdOrSlug/uninstall',
    (req, res) => {
      const { integrationIdOrSlug } = req.query;

      if (options) {
        res
          .status(options.errorStatus)
          .json({ error: { message: options.errorMessage } });
        return;
      }

      if (integrationIdOrSlug === 'error') {
        res.sendStatus(500);
        return;
      }

      res.sendStatus(200);
    }
  );
}
