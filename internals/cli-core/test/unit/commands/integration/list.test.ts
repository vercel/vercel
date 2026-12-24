import { beforeEach, describe, expect, it, vi } from 'vitest';
import integrationCommand from '../../../../src/commands/integration';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { useResources } from '../../../mocks/integration';
import { defaultProject, useProject } from '../../../mocks/project';
import { type Team, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import createLineIterator from 'line-async-iterator';
import { execSync } from 'child_process';
import { outputFile } from 'fs-extra';
import { join } from 'path';
import { parseSpacedTableRow } from '../../../helpers/parse-table';

describe('integration', () => {
  describe('list', () => {
    beforeEach(() => {
      useUser();
    });

    describe('--help', () => {
      it('tracks telemetry', async () => {
        const command = 'integration';
        const subcommand = 'list';

        client.setArgv(command, subcommand, '--help');
        const exitCodePromise = integrationCommand(client);
        await expect(exitCodePromise).resolves.toEqual(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'flag:help',
            value: `${command}:${subcommand}`,
          },
        ]);
      });
    });

    describe('table responses', () => {
      let team: Team;
      beforeEach(() => {
        const teams = useTeams('team_dummy');
        team = Array.isArray(teams) ? teams[0] : teams.teams[0];
        client.config.currentTeam = team.id;
        const cwd = setupUnitFixture('commands/integration/list');
        client.cwd = cwd;
        useResources();
        useProject({
          ...defaultProject,
          id: 'prj_connected',
          name: 'connected-project',
        });
      });

      it('returns only marketplace resources for the linked project', async () => {
        client.setArgv('integration', 'list');
        const exitCode = await integrationCommand(client);
        expect(exitCode, 'exit code for "integration"').toEqual(0);
        const lines = createLineIterator(client.stderr);

        let line = await lines.next();
        expect(line.value).toEqual('Retrieving project…');

        line = await lines.next();
        expect(line.value).toEqual('Retrieving resources…');

        line = await lines.next();
        expect(line.value).toEqual(
          `> Integration resources for project connected-project in ${team.slug}:`
        );

        line = await lines.next();
        const header = parseSpacedTableRow(line.value ?? '');
        expect(header).toEqual([
          'Name',
          'Status',
          'Product',
          'Integration',
          'Projects',
        ]);

        line = await lines.next();
        let data = parseSpacedTableRow(line.value ?? '');
        expect(data).toEqual([
          'store-acme-connected-project',
          '–',
          'Acme',
          'acme',
          'connected-project',
        ]);

        line = await lines.next();
        data = parseSpacedTableRow(line.value ?? '');
        expect(data).toEqual([
          'store-foo-bar-both-projects',
          '● Initializing',
          'Foo Bar',
          'foo-bar',
          'connected-project',
          ' other-project',
        ]);
      });

      it('should track subcommand usage', async () => {
        client.setArgv('integration', 'list');
        const exitCode = await integrationCommand(client);
        expect(exitCode, 'exit code for "integration"').toEqual(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'subcommand:list',
            value: 'list',
          },
        ]);
      });

      describe('[project] positional argument', () => {
        beforeEach(() => {
          // Make sure we're not in a linked project
          client.cwd = '/';
        });

        it('returns only marketplace resources for project specified in positional argument', async () => {
          client.setArgv('integration', 'list', 'connected-project');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);
          const lines = createLineIterator(client.stderr);

          let line = await lines.next();
          expect(line.value).toEqual('Retrieving resources…');

          line = await lines.next();
          expect(line.value).toEqual(
            `> Integration resources for project connected-project in ${team.slug}:`
          );

          line = await lines.next();
          const header = parseSpacedTableRow(line.value ?? '');
          expect(header).toEqual([
            'Name',
            'Status',
            'Product',
            'Integration',
            'Projects',
          ]);

          line = await lines.next();
          let data = parseSpacedTableRow(line.value ?? '');
          expect(data).toEqual([
            'store-acme-connected-project',
            '–',
            'Acme',
            'acme',
            'connected-project',
          ]);

          line = await lines.next();
          data = parseSpacedTableRow(line.value ?? '');
          expect(data).toEqual([
            'store-foo-bar-both-projects',
            '● Initializing',
            'Foo Bar',
            'foo-bar',
            'connected-project',
            ' other-project',
          ]);
        });

        it('should track redacted project name positional argument', async () => {
          client.setArgv('integration', 'list', 'connected-project');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);

          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            {
              key: 'subcommand:list',
              value: 'list',
            },
            {
              key: 'argument:project',
              value: '[REDACTED]',
            },
          ]);
        });
      });

      describe('--all', () => {
        it('returns all projects with the --all flag', async () => {
          client.setArgv('integration', 'list', '--all');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);
          const lines = createLineIterator(client.stderr);

          let line = await lines.next();
          expect(line.value).toEqual('Retrieving resources…');

          line = await lines.next();
          expect(line.value).toEqual(`> Integrations in ${team.slug}:`);

          line = await lines.next();
          const header = parseSpacedTableRow(line.value ?? '');
          expect(header).toEqual([
            'Name',
            'Status',
            'Product',
            'Integration',
            'Projects',
          ]);

          line = await lines.next();
          let data = parseSpacedTableRow(line.value ?? '');
          expect(data).toEqual([
            'store-acme-connected-project',
            '–',
            'Acme',
            'acme',
            'connected-project',
          ]);

          line = await lines.next();
          data = parseSpacedTableRow(line.value ?? '');
          expect(data).toEqual([
            'store-acme-other-project',
            '● Available',
            'Acme',
            'acme',
            'other-project',
          ]);

          line = await lines.next();
          data = parseSpacedTableRow(line.value ?? '');
          expect(data).toEqual([
            'store-foo-bar-both-projects',
            '● Initializing',
            'Foo Bar',
            'foo-bar',
            'connected-project',
            ' other-project',
          ]);

          line = await lines.next();
          data = parseSpacedTableRow(line.value ?? '');
          expect(data).toEqual([
            'store-acme-no-projects',
            '● Available',
            'Acme',
            'acme',
            '–',
          ]);
        });

        it('should track usage with --all flag', async () => {
          client.setArgv('integration', 'list', '--all');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);

          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            {
              key: 'subcommand:list',
              value: 'list',
            },
            {
              key: 'flag:all',
              value: 'TRUE',
            },
          ]);
        });
      });

      describe('--integration', () => {
        it('returns only the selected integration when filtering', async () => {
          client.setArgv('integration', 'list', '--integration', 'acme');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);
          const lines = createLineIterator(client.stderr);

          let line = await lines.next();
          expect(line.value).toEqual('Retrieving project…');

          line = await lines.next();
          expect(line.value).toEqual('Retrieving resources…');

          line = await lines.next();
          expect(line.value).toEqual(
            `> Integration resources for project connected-project in ${team.slug}:`
          );

          line = await lines.next();
          const header = parseSpacedTableRow(line.value ?? '');
          expect(header).toEqual([
            'Name',
            'Status',
            'Product',
            'Integration',
            'Projects',
          ]);

          line = await lines.next();
          const data = parseSpacedTableRow(line.value ?? '');
          expect(data).toEqual([
            'store-acme-connected-project',
            '–',
            'Acme',
            'acme',
            'connected-project',
          ]);
        });

        it('handles --integration and --all flags simultaneously', async () => {
          client.setArgv(
            'integration',
            'list',
            '--all',
            '--integration',
            'acme'
          );
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);
          const lines = createLineIterator(client.stderr);

          let line = await lines.next();
          expect(line.value).toEqual('Retrieving resources…');

          line = await lines.next();
          expect(line.value).toEqual(`> Integrations in ${team.slug}:`);

          line = await lines.next();
          const header = parseSpacedTableRow(line.value ?? '');
          expect(header).toEqual([
            'Name',
            'Status',
            'Product',
            'Integration',
            'Projects',
          ]);

          line = await lines.next();
          let data = parseSpacedTableRow(line.value ?? '');
          expect(data).toEqual([
            'store-acme-connected-project',
            '–',
            'Acme',
            'acme',
            'connected-project',
          ]);

          line = await lines.next();
          data = parseSpacedTableRow(line.value ?? '');
          expect(data).toEqual([
            'store-acme-other-project',
            '● Available',
            'Acme',
            'acme',
            'other-project',
          ]);

          line = await lines.next();
          data = parseSpacedTableRow(line.value ?? '');
          expect(data).toEqual([
            'store-acme-no-projects',
            '● Available',
            'Acme',
            'acme',
            '–',
          ]);
        });

        it('should track usage with --integration flag for known value', async () => {
          client.setArgv('integration', 'list', '--integration', 'acme');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);

          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            {
              key: 'subcommand:list',
              value: 'list',
            },
            {
              key: 'option:integration',
              value: 'acme',
            },
          ]);
        });

        it('should track redacted usage with --integration flag for unknown value', async () => {
          client.setArgv('integration', 'list', '--integration', 'other');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);

          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            {
              key: 'subcommand:list',
              value: 'list',
            },
            {
              key: 'option:integration',
              value: '[REDACTED]',
            },
          ]);
        });
      });

      describe('no linked project', () => {
        it('lists every resource in the team when the directory has no link', async () => {
          client.cwd = setupTmpDir();
          client.setArgv('integration', 'list');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);
          expect(client.stderr.getFullOutput()).not.toContain(
            'No project linked.'
          );
          const lines = createLineIterator(client.stderr);

          let line = await lines.next();
          expect(line.value).toEqual('Retrieving resources…');

          line = await lines.next();
          expect(line.value).toEqual(
            `> Integrations in ${team.slug} (no project linked):`
          );

          line = await lines.next();
          const header = parseSpacedTableRow(line.value ?? '');
          expect(header).toEqual([
            'Name',
            'Status',
            'Product',
            'Integration',
            'Projects',
          ]);

          line = await lines.next();
          let data = parseSpacedTableRow(line.value ?? '');
          expect(data).toEqual([
            'store-acme-connected-project',
            '–',
            'Acme',
            'acme',
            'connected-project',
          ]);

          line = await lines.next();
          data = parseSpacedTableRow(line.value ?? '');
          expect(data).toEqual([
            'store-acme-other-project',
            '● Available',
            'Acme',
            'acme',
            'other-project',
          ]);
        });

        it('returns the same JSON as --all when the directory has no link', async () => {
          client.cwd = setupTmpDir();
          client.setArgv('integration', 'list', '--all', '--format=json');
          expect(await integrationCommand(client)).toEqual(0);
          const withAll = JSON.parse(client.stdout.getFullOutput());

          client.reset();
          useUser();
          useTeams('team_dummy');
          client.config.currentTeam = team.id;
          useResources();
          client.cwd = setupTmpDir();
          client.setArgv('integration', 'list', '--format=json');
          expect(await integrationCommand(client)).toEqual(0);
          const withoutLink = JSON.parse(client.stdout.getFullOutput());

          expect(withoutLink.resources).toHaveLength(7);
          expect(withoutLink).toEqual(withAll);
        });

        it('keeps the --integration filter when the directory has no link', async () => {
          client.cwd = setupTmpDir();
          client.setArgv(
            'integration',
            'list',
            '--integration',
            'acme',
            '--format=json'
          );
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);

          const { resources } = JSON.parse(client.stdout.getFullOutput());
          expect(resources.length).toBeGreaterThan(0);
          expect(
            resources.map((resource: { product: string }) => resource.product)
          ).toEqual(resources.map(() => 'Acme'));
          expect(
            resources.map((resource: { name: string }) => resource.name)
          ).toContain('store-acme-other-project');
        });

        it('uses the project of VERCEL_ORG_ID and VERCEL_PROJECT_ID, not the team', async () => {
          client.cwd = setupTmpDir();
          vi.stubEnv('VERCEL_ORG_ID', team.id);
          vi.stubEnv('VERCEL_PROJECT_ID', 'prj_connected');
          try {
            client.setArgv('integration', 'list', '--format=json');
            const exitCode = await integrationCommand(client);
            expect(exitCode, 'exit code for "integration"').toEqual(0);
          } finally {
            vi.unstubAllEnvs();
          }

          const { resources } = JSON.parse(client.stdout.getFullOutput());
          expect(
            resources.map((resource: { name: string }) => resource.name)
          ).toEqual([
            'store-acme-connected-project',
            'store-foo-bar-both-projects',
          ]);
        });
      });

      describe('--format=json', () => {
        it('returns JSON output for the linked project', async () => {
          client.setArgv('integration', 'list', '--format=json');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);

          const jsonOutput = JSON.parse(client.stdout.getFullOutput());
          expect(jsonOutput).toHaveProperty('resources');
          expect(jsonOutput.resources).toHaveLength(2);
          expect(jsonOutput.resources[0]).toMatchObject({
            name: 'store-acme-connected-project',
            product: 'Acme',
            projects: ['connected-project'],
          });
          expect(jsonOutput.resources[0]).not.toHaveProperty('integration');
          expect(jsonOutput.resources[0]).toHaveProperty('installationId');
          expect(jsonOutput.resources[1]).toMatchObject({
            name: 'store-foo-bar-both-projects',
            product: 'Foo Bar',
            projects: ['connected-project', 'other-project'],
          });
        });

        it('returns JSON output with --all flag', async () => {
          client.setArgv('integration', 'list', '--all', '--format=json');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);

          const jsonOutput = JSON.parse(client.stdout.getFullOutput());
          expect(jsonOutput).toHaveProperty('resources');
          expect(jsonOutput.resources).toHaveLength(7);
        });

        it('should track --format option in telemetry', async () => {
          client.setArgv('integration', 'list', '--format=json');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);

          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            {
              key: 'subcommand:list',
              value: 'list',
            },
            {
              key: 'option:format',
              value: 'json',
            },
          ]);
        });

        it('omits claim_status entirely for non-sandbox resources', async () => {
          client.setArgv('integration', 'list', '--format=json');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(0);

          const jsonOutput = JSON.parse(client.stdout.getFullOutput());
          for (const resource of jsonOutput.resources) {
            expect(resource).not.toHaveProperty('claim_status');
          }
        });
      });
    });

    describe('no linked project, request', () => {
      let team: Team;
      let requestedTeamIds: unknown[];

      beforeEach(() => {
        const teams = useTeams('team_dummy');
        team = Array.isArray(teams) ? teams[0] : teams.teams[0];
        client.config.currentTeam = team.id;
        client.cwd = setupTmpDir();
        requestedTeamIds = [];
        client.scenario.get('/:version/storage/stores', (req, res) => {
          requestedTeamIds.push(req.query.teamId);
          res.json({ stores: [] });
        });
      });

      it('requests the resources of the current team and names it when it has none', async () => {
        client.setArgv('integration', 'list');
        const exitCode = await integrationCommand(client);
        expect(exitCode, 'exit code for "integration"').toEqual(0);

        expect(requestedTeamIds).toEqual([team.id]);
        await expect(client.stderr).toOutput(
          `No resources in ${team.slug} (no project linked).`
        );
      });

      it('keeps the short empty message with --all', async () => {
        client.setArgv('integration', 'list', '--all');
        const exitCode = await integrationCommand(client);
        expect(exitCode, 'exit code for "integration"').toEqual(0);

        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('No resources found.');
        expect(stderr).not.toContain('(no project linked)');
      });

      it('lists the team in a Git repository with no repository link', async () => {
        execSync('git init', { cwd: client.cwd, stdio: 'ignore' });

        client.setArgv('integration', 'list', '--format=json');
        const exitCode = await integrationCommand(client);
        expect(exitCode, 'exit code for "integration"').toEqual(0);

        expect(requestedTeamIds).toEqual([team.id]);
        expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
          resources: [],
        });
      });

      it('requests the selected team in an agent run', async () => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.ignoresSavedTeam = true;

        client.setArgv('integration', 'list', '--format=json');
        const exitCode = await integrationCommand(client);
        expect(exitCode, 'exit code for "integration"').toEqual(0);

        expect(requestedTeamIds).toEqual([team.id]);
        expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
          resources: [],
        });
        expect(client.stderr.getFullOutput()).not.toContain(
          'No project linked.'
        );
      });
    });

    describe('errors', () => {
      it('should error when there is no team', async () => {
        client.setArgv('integration', 'list');
        const exitCode = await integrationCommand(client);
        expect(exitCode, 'exit code for "integration"').toEqual(1);
        await expect(client.stderr).toOutput('Error: Team not found.');
      });

      describe('a link that does not resolve to one project', () => {
        const NO_PROJECT_LINKED =
          'Error: No project linked. Either use `vc link` to link a project, or the `--all` option to list all resources.';
        let team: Team;
        let storesRequested: boolean;

        beforeEach(() => {
          const teams = useTeams('team_dummy');
          team = Array.isArray(teams) ? teams[0] : teams.teams[0];
          client.config.currentTeam = team.id;
          storesRequested = false;
          client.scenario.get('/:version/storage/stores', (_req, res) => {
            storesRequested = true;
            res.json({ stores: [] });
          });
        });

        it('should error when the linked project is not found', async () => {
          client.scenario.get('/v9/projects/:projectName', (_req, res) => {
            return res.status(404).json({});
          });
          client.cwd = setupUnitFixture('commands/integration/list');

          client.setArgv('integration', 'list');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(1);
          await expect(client.stderr).toOutput(NO_PROJECT_LINKED);
          expect(storesRequested).toBe(false);
        });

        it('should error when a repository link has several projects and the run cannot ask', async () => {
          client.cwd = setupTmpDir();
          await outputFile(
            join(client.cwd, '.vercel', 'repo.json'),
            JSON.stringify({
              remoteName: 'origin',
              orgId: team.id,
              projects: [
                { id: 'prj_a', name: 'a', directory: 'apps/a', orgId: team.id },
                { id: 'prj_b', name: 'b', directory: 'apps/b', orgId: team.id },
              ],
            })
          );
          client.nonInteractive = true;

          client.setArgv('integration', 'list', '--format=json');
          const exitCode = await integrationCommand(client);
          expect(exitCode, 'exit code for "integration"').toEqual(1);
          await expect(client.stderr).toOutput(NO_PROJECT_LINKED);
          expect(client.stdout.getFullOutput()).toEqual('');
          expect(storesRequested).toBe(false);
        });

        it('should error when VERCEL_ORG_ID is set without VERCEL_PROJECT_ID', async () => {
          client.cwd = setupTmpDir();
          vi.stubEnv('VERCEL_ORG_ID', team.id);
          vi.stubEnv('VERCEL_PROJECT_ID', '');
          try {
            client.setArgv('integration', 'list');
            const exitCode = await integrationCommand(client);
            expect(exitCode, 'exit code for "integration"').toEqual(1);
          } finally {
            vi.unstubAllEnvs();
          }

          await expect(client.stderr).toOutput(NO_PROJECT_LINKED);
          expect(storesRequested).toBe(false);
        });
      });

      it('should error when multiple arguments passed', async () => {
        const teams = useTeams('team_dummy');
        const team = Array.isArray(teams) ? teams[0] : teams.teams[0];
        client.config.currentTeam = team.id;
        const cwd = setupUnitFixture('commands/integration/list');
        client.cwd = cwd;

        client.setArgv(
          'integration',
          'list',
          'current-project',
          'other-project'
        );
        const exitCode = await integrationCommand(client);
        expect(exitCode, 'exit code for "integration"').toEqual(1);
        await expect(client.stderr).toOutput(
          'Error: Invalid number of arguments. Usage: `vercel integration list [project]'
        );
      });

      it('should error when an argument is passed with the --all flag at the same time', async () => {
        const teams = useTeams('team_dummy');
        const team = Array.isArray(teams) ? teams[0] : teams.teams[0];
        client.config.currentTeam = team.id;
        const cwd = setupUnitFixture('commands/integration/list');
        client.cwd = cwd;

        client.setArgv('integration', 'list', 'other-project', '--all');
        const exitCode = await integrationCommand(client);
        expect(exitCode, 'exit code for "integration"').toEqual(2);
        await expect(client.stderr).toOutput(
          'Error: Cannot specify a project when using the `--all` option.'
        );
      });
    });
  });
});
