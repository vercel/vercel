import stripAnsi from 'strip-ansi';
import { beforeEach, describe, expect, it } from 'vitest';
import { disconnectAllDigest } from '../../../../src/commands/integration-resource/disconnect';
import integrationCommand from '../../../../src/commands/integration';
import integrationResourceCommand from '../../../../src/commands/integration-resource';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import {
  type ConnectionFixture,
  useConnectedResource,
  useResources,
} from '../../../mocks/integration';
import { defaultProject, useProject } from '../../../mocks/project';
import { type Team, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import type {
  Resource,
  ResourceConnection,
} from '../../../../src/util/integration-resource/types';

describe('integration-resource', () => {
  describe('disconnect', () => {
    beforeEach(() => {
      useUser();
    });

    describe('happy path', () => {
      let team: Team;
      beforeEach(() => {
        const teams = useTeams('team_dummy');
        team = Array.isArray(teams) ? teams[0] : teams.teams[0];
        client.config.currentTeam = team.id;
      });

      it('disconnects a project from a resource', async () => {
        useResources();
        const resource = 'store-acme-connected-project';
        const project = 'connected-project';
        mockDisconnectResourceFromProject();

        client.setArgv('integration-resource', 'disconnect', resource, project);
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');
        await expect(client.stderr).toOutput(
          `Disconnects project ${project} from resource ${resource} and removes the environment variables it added.`
        );
        await expect(client.stderr).toOutput(
          `? Disconnect project ${project} from resource`
        );
        client.stdin.write('y\n');

        await expect(client.stderr).toOutput('Disconnecting resource…');
        await expect(client.stderr).toOutput(
          `> Success! Disconnected ${project} from ${resource}`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('disconnects a resource selected by its stable ID while retaining confirmation', async () => {
        const resourceId = 'store_1';
        const resourceName = 'store-acme-connected-project';
        const project = 'connected-project';
        const deletedConnections: [string, string][] = [];
        useResources();
        mockDisconnectResourceFromProject({
          onDeleteRequest(resourceId, connectionId) {
            deletedConnections.push([resourceId, connectionId]);
          },
        });

        client.setArgv(
          'integration-resource',
          'disconnect',
          resourceId,
          project
        );
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput(
          `Disconnects project ${project} from resource ${resourceName}`
        );
        await expect(client.stderr).toOutput(
          `? Disconnect project ${project} from resource`
        );
        expect(deletedConnections).toEqual([]);
        client.stdin.write('y\n');

        await expect(exitCodePromise).resolves.toEqual(0);
        expect(deletedConnections).toEqual([[resourceId, 'spc_1']]);
      });

      it('skips confirmation when disconnecting a project from a resource with the `--yes` flag', async () => {
        useResources();
        const resource = 'store-acme-connected-project';
        const project = 'connected-project';
        mockDisconnectResourceFromProject();

        client.setArgv(
          'integration-resource',
          'disconnect',
          resource,
          project,
          '--yes'
        );
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');
        await expect(client.stderr).toOutput('Disconnecting resource…');
        await expect(client.stderr).toOutput(
          `> Success! Disconnected ${project} from ${resource}`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('exits gracefully when cancelling during confirmation for disconnecting a project from a resource', async () => {
        useResources();
        const resource = 'store-acme-connected-project';
        const project = 'connected-project';
        mockDisconnectResourceFromProject();

        client.setArgv('integration-resource', 'disconnect', resource, project);
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');

        await expect(client.stderr).toOutput(
          `? Disconnect project ${project} from resource`
        );
        client.stdin.write('n\n');
        await expect(client.stderr).toOutput('> Canceled');

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('errors when the project is not connected to the resource', async () => {
        useResources();
        const resource = 'store-acme-no-projects';
        const project = 'connected-project';

        client.setArgv('integration-resource', 'disconnect', resource, project);
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');
        await expect(client.stderr).toOutput(
          `Error: Project ${project} is not connected to resource ${resource}.`
        );
        await expect(client.stderr).toOutput(
          'Run `vercel integration list` to see which projects are connected to each resource.'
        );

        await expect(exitCodePromise).resolves.toEqual(1);
      });

      it('disconnects the resource from the current project when no project specified', async () => {
        const cwd = setupUnitFixture('commands/integration/disconnect');
        client.cwd = cwd;
        const project = 'connected-project';

        useProject({
          ...defaultProject,
          id: 'prj_connected',
          name: project,
        });
        useResources();

        const resource = 'store-acme-connected-project';
        mockDisconnectResourceFromProject();

        client.setArgv('integration-resource', 'disconnect', resource);
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');
        await expect(client.stderr).toOutput(
          `Disconnects project ${project} from resource ${resource} and removes the environment variables it added.`
        );
        await expect(client.stderr).toOutput(
          `? Disconnect project ${project} from resource`
        );
        client.stdin.write('y\n');

        await expect(client.stderr).toOutput('Disconnecting resource…');
        await expect(client.stderr).toOutput(
          `> Success! Disconnected ${project} from ${resource}`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('disconnects every connection for one project and preserves other projects', async () => {
        const resource = resourceWithMultipleProjectConnections();
        const remainingConnections = [...resource.projectsMetadata!];
        const deletedConnectionIds: string[] = [];
        mockResources([resource]);
        mockDisconnectResourceFromProject({
          onDelete(connectionId) {
            deletedConnectionIds.push(connectionId);
            const index = remainingConnections.findIndex(
              connection => connection.id === connectionId
            );
            if (index !== -1) {
              remainingConnections.splice(index, 1);
            }
          },
        });

        client.setArgv(
          'integration-resource',
          'disconnect',
          resource.name,
          'connected-project'
        );
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput(
          `Disconnects all 2 connections of project connected-project from resource ${resource.name} and removes the environment variables they added.`
        );
        await expect(client.stderr).toOutput(
          '? Disconnect project connected-project from resource'
        );
        client.stdin.write('y\n');
        const exitCode = await exitCodePromise;

        expect(exitCode).toEqual(0);
        expect(deletedConnectionIds).toEqual(['spc_qa', 'spc_staging']);
        expect(remainingConnections).toEqual([
          expect.objectContaining({
            id: 'spc_other',
            projectId: 'prj_other',
          }),
        ]);
        await expect(client.stderr).toOutput(
          `> Success! Disconnected all 2 connections for connected-project from ${resource.name}`
        );
      });

      it('does not report complete success when only one project connection is deleted', async () => {
        const resource = resourceWithMultipleProjectConnections();
        const deletedConnectionIds: string[] = [];
        mockResources([resource]);
        mockDisconnectResourceFromProject({
          errorForConnectionId: 'spc_staging',
          onDelete(connectionId) {
            deletedConnectionIds.push(connectionId);
          },
        });

        client.setArgv(
          'integration-resource',
          'disconnect',
          resource.name,
          'connected-project',
          '--yes'
        );
        const exitCode = await integrationResourceCommand(client);

        expect(exitCode).toEqual(1);
        expect(deletedConnectionIds).toEqual(['spc_qa']);
        await expect(client.stderr).toOutput(
          'Error: A problem occurred while disconnecting: Response Error (500)'
        );
        expect(client.stderr.getFullOutput()).not.toContain('Success!');
      });

      it('disconnects all projects from a resource using the `--all` flag', async () => {
        useResources();
        const resource = 'store-foo-bar-both-projects';
        mockDisconnectResourceFromAllProjects();

        client.setArgv('integration-resource', 'disconnect', resource, '--all');
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');
        await expect(client.stderr).toOutput(
          `? Disconnect all projects from resource ${resource}? (y/N)`
        );
        expectProjectsListedOnce(['connected-project', 'other-project']);
        client.stdin.write('y\n');

        await expect(client.stderr).toOutput(
          'Disconnecting projects from resource…'
        );
        await expect(client.stderr).toOutput(
          `> Success! Disconnected all projects from ${resource}`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('exits gracefully when resource has no projects while using `--all` flag', async () => {
        useResources();
        const resource = 'store-acme-no-projects';

        client.setArgv('integration-resource', 'disconnect', resource, '--all');
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');
        await expect(client.stderr).toOutput(
          `> ${resource} has no projects to disconnect.`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('exits gracefully when cancelling during confirmation while using the `--all` flag', async () => {
        useResources();
        const resource = 'store-foo-bar-both-projects';
        mockDisconnectResourceFromAllProjects();

        client.setArgv('integration-resource', 'disconnect', resource, '--all');
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');
        await expect(client.stderr).toOutput(
          `? Disconnect all projects from resource ${resource}? (y/N)`
        );
        expectProjectsListedOnce(['connected-project', 'other-project']);
        client.stdin.write('n\n');
        await expect(client.stderr).toOutput('> Canceled');

        await expect(exitCodePromise).resolves.toEqual(0);
      });
    });

    describe('--all with connected projects', () => {
      const resource = { id: 'store_redis', name: 'fluid-chat-redis' };
      const fluidChat: ConnectionFixture = {
        projectId: 'prj_fluidchat',
        name: 'fluid-chat',
        environmentVariables: ['REDIS_URL', 'KV_URL', 'KV_REST_API_URL'],
        production: {
          id: 'dpl_fluidchat',
          url: 'fluid-chat-abc123-acme.vercel.app',
        },
      };
      const worker: ConnectionFixture = {
        projectId: 'prj_worker',
        name: 'worker',
        environments: ['preview'],
        environmentVariables: ['REDIS_URL'],
        production: { id: 'dpl_worker', url: 'worker-acme.vercel.app' },
      };
      const staleFluidChat = [
        '! 1 project has a production deployment: fluid-chat.',
        '  That deployment keeps the old environment variable values and keeps working.',
        '  The next deployment of the project will not have these variables.',
      ];

      function disconnectAll(...options: string[]) {
        client.setArgv(
          'integration',
          'resource',
          'disconnect',
          resource.name,
          '--all',
          ...options
        );
        return integrationCommand(client);
      }

      beforeEach(() => {
        const teams = useTeams('team_dummy');
        client.config.currentTeam = Array.isArray(teams)
          ? teams[0].id
          : teams.teams[0].id;
      });

      it('goes ahead for a person who answers yes, as before, without reading again', async () => {
        let reads = 0;
        const connection = (index: number, fixture: ConnectionFixture) => ({
          id: `spc_${index + 1}`,
          projectId: fixture.projectId,
          name: fixture.name,
          environments: ['production', 'preview', 'development'],
          environmentVariables: fixture.environmentVariables ?? [],
        });
        // A read after the prompt would see a second project. People keep
        // today's behavior, so there is none.
        client.scenario.get('/:version/storage/stores', (_req, res) => {
          reads++;
          const connected = reads === 1 ? [fluidChat] : [fluidChat, worker];
          res.json({
            stores: [
              {
                id: resource.id,
                externalResourceId: `ext_${resource.id}`,
                type: 'integration',
                name: resource.name,
                status: 'available',
                projectsMetadata: connected.map((fixture, index) =>
                  connection(index, fixture)
                ),
              },
            ],
          });
        });
        const { mutations } = useConnectedResource(resource, [fluidChat]);

        const exitCode = disconnectAll();
        await expect(client.stderr).toOutput(
          `? Disconnect all projects from resource ${resource.name}? (y/N)`
        );
        client.stdin.write('y\n');

        await expect(exitCode).resolves.toEqual(0);
        expect(reads).toEqual(1);
        expect(mutations).toEqual(['disconnect']);
        expect(client.stderr.getFullOutput()).not.toContain(
          'The connected projects changed since the preview.'
        );
      });

      it('looks up nothing for an agent whose approval has no digest', async () => {
        const { lookups, mutations } = useConnectedResource(resource, [
          fluidChat,
        ]);
        client.isAgent = true;
        client.nonInteractive = true;

        await expect(
          disconnectAll('--confirm-name', resource.name)
        ).resolves.toEqual(2);

        expect(lookups).toEqual([]);
        expect(mutations).toEqual([]);
      });

      it('stops an approval by name when the response has no project list', async () => {
        client.scenario.get('/:version/storage/stores', (_req, res) => {
          res.json({
            stores: [
              {
                id: resource.id,
                externalResourceId: `ext_${resource.id}`,
                type: 'integration',
                name: resource.name,
                status: 'available',
              },
            ],
          });
        });
        const { mutations } = useConnectedResource(resource, [fluidChat]);
        client.stdin.isTTY = false;

        await expect(
          disconnectAll('--confirm-name', resource.name)
        ).resolves.toEqual(1);
        expect(mutations).toEqual([]);
        expect(client.stdout.getFullOutput()).toEqual('');
      });

      describe('effects digest', () => {
        // The digest a preview of these connections would carry.
        const digestFor = (count: number) =>
          disconnectAllDigest({
            id: resource.id,
            projectsMetadata: Array.from({ length: count }, (_, index) => ({
              id: `spc_${index + 1}`,
            })),
          } as Resource);

        beforeEach(() => {
          client.isAgent = true;
          client.nonInteractive = true;
        });

        it('stops an agent without it, naming the digest in the next step', async () => {
          const { mutations } = useConnectedResource(resource, [fluidChat]);

          await expect(
            disconnectAll('--confirm-name', resource.name)
          ).resolves.toEqual(2);

          expect(mutations).toEqual([]);
          const digest = digestFor(1);
          expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
            status: 'action_required',
            reason: 'confirmation_required',
            data: { effectsDigest: digest },
            next: [
              {
                command: `vercel integration resource disconnect ${resource.name} --all --confirm-name ${resource.name} --effects-digest ${digest}`,
              },
            ],
          });
        });

        it('disconnects every project for an agent with the matching digest', async () => {
          const { mutations } = useConnectedResource(resource, [fluidChat]);

          await expect(
            disconnectAll(
              '--confirm-name',
              resource.name,
              '--effects-digest',
              digestFor(1)
            )
          ).resolves.toEqual(0);

          expect(mutations).toEqual(['disconnect']);
        });

        it('changes nothing when a project was connected since the preview', async () => {
          const { mutations } = useConnectedResource(resource, [
            fluidChat,
            { projectId: 'prj_new', name: 'new-app', production: null },
          ]);

          await expect(
            disconnectAll(
              '--confirm-name',
              resource.name,
              '--effects-digest',
              digestFor(1)
            )
          ).resolves.toEqual(1);

          expect(mutations).toEqual([]);
          const payload = JSON.parse(client.stdout.getFullOutput());
          expect(payload.reason).toEqual('effects_changed');
          expect(payload.next[0].command).toContain(
            `--effects-digest ${digestFor(2)}`
          );
        });
      });

      it('previews the projects, warns about a production deployment, and reports what the disconnect removed', async () => {
        const { lookups, mutations } = useConnectedResource(resource, [
          fluidChat,
          worker,
        ]);

        await expect(
          disconnectAll('--confirm-name', resource.name)
        ).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toEqual(
          [
            'Retrieving resource…',
            'Checking production deployments…',
            '  Disconnects 2 projects and removes their environment variables:',
            '    fluid-chat (production, preview, development)',
            '      KV_REST_API_URL, KV_URL, REDIS_URL',
            '    worker (preview)',
            '      REDIS_URL',
            ...staleFluidChat,
            'Disconnecting projects from resource…',
            '> Success! Disconnected all projects from fluid-chat-redis',
            '  Projects        fluid-chat, worker',
            '  Removed         KV_REST_API_URL, KV_URL, REDIS_URL',
            '',
          ].join('\n')
        );
        expect(client.stdout.getFullOutput()).toEqual('');
        // The preview-only project cannot be stale, so it gets no lookup.
        expect(lookups).toEqual(['prj_fluidchat']);
        expect(mutations).toEqual(['disconnect']);
      });

      it('prints every project and every variable name', async () => {
        const projects: ConnectionFixture[] = Array.from(
          { length: 7 },
          (_, index) => ({
            projectId: `prj_${index + 1}`,
            name: `project-${index + 1}`,
            environmentVariables: [`REDIS_URL_${index + 1}`],
            production: {
              id: `dpl_${index + 1}`,
              url: `project-${index + 1}-acme.vercel.app`,
            },
          })
        );
        useConnectedResource(resource, projects);

        await expect(
          disconnectAll('--confirm-name', resource.name)
        ).resolves.toEqual(0);

        const stderr = client.stderr.getFullOutput();
        expect(stderr.match(/^ {4}project-\d \(production/gm)).toHaveLength(7);
        expect(stderr).toContain(
          [
            '! 7 projects have a production deployment: project-1, project-2, project-3, project-4, project-5, and 2 more.',
            '  Those deployments keep the old environment variable values and keep working.',
            '  The next deployment of each project will not have these variables.',
            'Disconnecting projects from resource…',
            '> Success! Disconnected all projects from fluid-chat-redis',
            '  Projects        project-1, project-2, project-3, project-4, project-5, project-6, project-7',
            '  Removed         REDIS_URL_1, REDIS_URL_2, REDIS_URL_3, REDIS_URL_4, REDIS_URL_5, REDIS_URL_6, REDIS_URL_7',
            '',
          ].join('\n')
        );
      });

      it('names each project that it did not check, after the disconnect', async () => {
        const { mutations } = useConnectedResource(resource, [
          { ...fluidChat, production: 500 },
        ]);

        await expect(
          disconnectAll('--confirm-name', resource.name)
        ).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toEqual(
          [
            'Retrieving resource…',
            'Checking production deployments…',
            '  Disconnects 1 project and removes its environment variables:',
            '    fluid-chat (production, preview, development)',
            '      KV_REST_API_URL, KV_URL, REDIS_URL',
            "  Couldn't check 1 project for a production deployment: fluid-chat.",
            'Disconnecting projects from resource…',
            '> Success! Disconnected all projects from fluid-chat-redis',
            '  Projects        fluid-chat',
            '  Removed         KV_REST_API_URL, KV_URL, REDIS_URL',
            '',
            '! 1 project was not checked for a production deployment: fluid-chat.',
            '  If it has a production deployment, that deployment still has the old environment variable values.',
            '  Project ID      prj_fluidchat (fluid-chat)',
            '',
            '  List the production deployments of a project by its ID:',
            '    vercel list <PROJECT_ID> --environment production',
            '',
          ].join('\n')
        );
        expect(mutations).toEqual(['disconnect']);
      });

      it('shows the preview and the warning before the prompt, and changes nothing when declined', async () => {
        const { mutations } = useConnectedResource(resource, [fluidChat]);

        const exitCodePromise = disconnectAll();
        await expect(client.stderr).toOutput(
          '? Disconnect all projects from resource fluid-chat-redis? (y/N)'
        );

        const beforePrompt = stripAnsi(client.stderr.getFullOutput()).split(
          '? Disconnect all projects'
        )[0];
        expect(beforePrompt).toContain(
          [
            '  Disconnects 1 project and removes its environment variables:',
            '    fluid-chat (production, preview, development)',
            '      KV_REST_API_URL, KV_URL, REDIS_URL',
            ...staleFluidChat,
          ].join('\n')
        );
        expect(beforePrompt).toContain(
          'Disconnects 1 project from resource fluid-chat-redis and removes its environment variables.'
        );
        expectProjectsListedOnce(['fluid-chat']);
        client.stdin.write('n\n');

        await expect(client.stderr).toOutput('> Canceled');
        await expect(exitCodePromise).resolves.toEqual(0);
        expect(mutations).toEqual([]);
        expect(client.stderr.getFullOutput()).not.toContain('Projects   ');
      });

      it('names each project one time before the prompt when no warning applies', async () => {
        useConnectedResource(resource, [
          {
            projectId: 'prj_storefront',
            name: 'storefront',
            environmentVariables: ['REDIS_URL'],
            production: null,
          },
          {
            projectId: 'prj_billing',
            name: 'billing-worker',
            environmentVariables: ['REDIS_URL'],
            production: null,
          },
        ]);

        const exitCodePromise = disconnectAll();
        await expect(client.stderr).toOutput(
          '? Disconnect all projects from resource fluid-chat-redis? (y/N)'
        );

        const beforePrompt = stripAnsi(client.stderr.getFullOutput()).split(
          '? Disconnect all projects'
        )[0];
        expect(beforePrompt).toContain(
          [
            'Retrieving resource…',
            'Checking production deployments…',
            '  Disconnects 2 projects and removes their environment variables:',
            '    storefront (production, preview, development)',
            '      REDIS_URL',
            '    billing-worker (production, preview, development)',
            '      REDIS_URL',
            '',
          ].join('\n')
        );
        expect(beforePrompt.split('storefront')).toHaveLength(2);
        expect(beforePrompt.split('billing-worker')).toHaveLength(2);
        client.stdin.write('n\n');

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('refuses to disconnect when the response has no project list', async () => {
        const mutations: string[] = [];
        mockResources([
          {
            id: 'store_no_list',
            externalResourceId: 'ext_store_no_list',
            type: 'integration',
            name: 'no-list',
          },
        ]);
        client.scenario.delete(
          '/:version/storage/stores/:resourceId/connections',
          (_req, res) => {
            mutations.push('disconnect');
            res.status(200).end();
          }
        );

        client.setArgv(
          'integration',
          'resource',
          'disconnect',
          'no-list',
          '--all'
        );
        // A person gets the old heading and cancel, as before.
        await expect(integrationCommand(client)).resolves.toEqual(0);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          'The following projects will be disconnected:'
        );
        expect(stderr).toContain('Canceled');
        expect(stderr).not.toContain("aren't listed");
        expect(stderr).not.toContain('(y/N)');
        expect(mutations).toEqual([]);
      });

      it('deletes no connection and looks up no project without an approval in a non-interactive run', async () => {
        const { lookups, mutations } = useConnectedResource(resource, [
          fluidChat,
        ]);
        client.stdin.isTTY = false;

        await expect(disconnectAll()).resolves.toEqual(1);

        expect(client.stderr.getFullOutput()).toContain(
          'Disconnects 1 project from resource fluid-chat-redis and removes its environment variables: fluid-chat.'
        );
        expect(client.stderr.getFullOutput()).toContain(
          `integration resource disconnect fluid-chat-redis --all --confirm-name fluid-chat-redis`
        );
        expect(client.stdout.getFullOutput()).toEqual('');
        expect(lookups).toEqual([]);
        expect(mutations).toEqual([]);
      });

      it.each([
        '--json',
        '--format=json',
      ])('returns the projects and the warning with %s', async format => {
        const { mutations } = useConnectedResource(resource, [
          fluidChat,
          worker,
        ]);

        await expect(
          disconnectAll('--confirm-name', resource.name, format)
        ).resolves.toEqual(0);

        expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
          resource: 'fluid-chat-redis',
          disconnected: true,
          projects: ['fluid-chat', 'worker'],
          disconnectedProjects: [
            {
              id: 'prj_fluidchat',
              name: 'fluid-chat',
              environments: ['production', 'preview', 'development'],
              environmentVariables: ['KV_REST_API_URL', 'KV_URL', 'REDIS_URL'],
              hasProductionDeployment: true,
              productionDeploymentCheck: 'checked',
            },
            {
              id: 'prj_worker',
              name: 'worker',
              environments: ['preview'],
              environmentVariables: ['REDIS_URL'],
              hasProductionDeployment: null,
              productionDeploymentCheck: 'not_needed',
            },
          ],
          warnings: [
            {
              reason: 'production_deployment_affected',
              message:
                '1 project has a production deployment: fluid-chat. That deployment keeps the old environment variable values and keeps working. The next deployment of the project will not have these variables.',
            },
          ],
        });
        // The progress lines are not new. The preview, the warning, and the
        // receipt must stay out of a JSON run.
        expect(client.stderr.getFullOutput()).toEqual(
          'Retrieving resource…\nDisconnecting projects from resource…\n'
        );
        expect(mutations).toEqual(['disconnect']);
      });

      it('gives no advice to deploy again after a disconnect', async () => {
        useConnectedResource(resource, [fluidChat]);

        await expect(
          disconnectAll('--confirm-name', resource.name)
        ).resolves.toEqual(0);

        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          [
            ...staleFluidChat,
            'Disconnecting projects from resource…',
            '> Success! Disconnected all projects from fluid-chat-redis',
            '  Projects        fluid-chat',
            '  Removed         KV_REST_API_URL, KV_URL, REDIS_URL',
            '',
          ].join('\n')
        );
        expect(stderr).not.toMatch(/redeploy/i);
        expect(client.stdout.getFullOutput()).toEqual('');
      });

      it('gives no advice to deploy again after a disconnect with --json', async () => {
        useConnectedResource(resource, [fluidChat]);

        await expect(
          disconnectAll('--confirm-name', resource.name, '--json')
        ).resolves.toEqual(0);

        const stdout = client.stdout.getFullOutput();
        const result = JSON.parse(stdout);
        expect(result.warnings).toEqual([
          {
            reason: 'production_deployment_affected',
            message:
              '1 project has a production deployment: fluid-chat. That deployment keeps the old environment variable values and keeps working. The next deployment of the project will not have these variables.',
          },
        ]);
        // No project is unchecked, so no step is left.
        expect(result).not.toHaveProperty('next');
        expect(stdout).not.toMatch(/redeploy/i);
        expect(client.stderr.getFullOutput()).not.toMatch(/redeploy/i);
      });

      it('changes nothing for a resource with no connected projects', async () => {
        const { lookups, mutations } = useConnectedResource(resource, []);

        await expect(disconnectAll('--yes')).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toEqual(
          'Retrieving resource…\n> fluid-chat-redis has no projects to disconnect.\n'
        );
        expect(lookups).toEqual([]);
        expect(mutations).toEqual([]);
      });

      it('looks up no project when it disconnects one project', async () => {
        const { lookups } = useConnectedResource(resource, [fluidChat]);
        client.scenario.delete(
          '/:version/storage/stores/:resourceId/connections/:connectionId',
          (_req, res) => {
            res.status(200).end();
          }
        );

        client.setArgv(
          'integration',
          'resource',
          'disconnect',
          resource.name,
          'fluid-chat',
          '--confirm-name',
          resource.name
        );
        await expect(integrationCommand(client)).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toEqual(
          'Retrieving resource…\nDisconnecting resource…\n> Success! Disconnected fluid-chat from fluid-chat-redis\n'
        );
        expect(lookups).toEqual([]);
      });
    });

    describe('--format=json', () => {
      let team: Team;
      beforeEach(() => {
        const teams = useTeams('team_dummy');
        team = Array.isArray(teams) ? teams[0] : teams.teams[0];
        client.config.currentTeam = team.id;
        useResources();
      });

      it('returns JSON output when disconnecting a single project with --yes', async () => {
        useResources();
        const resource = 'store-acme-connected-project';
        const project = 'connected-project';
        mockDisconnectResourceFromProject();

        client.setArgv(
          'integration-resource',
          'disconnect',
          resource,
          project,
          '--yes',
          '--format=json'
        );
        const exitCode = await integrationResourceCommand(client);
        expect(exitCode).toEqual(0);

        const jsonOutput = JSON.parse(client.stdout.getFullOutput());
        expect(jsonOutput).toEqual({
          resource,
          disconnected: true,
          projects: [project],
          warnings: [
            {
              reason: 'deprecated',
              message: `--yes is deprecated for this command. Use --confirm-name ${resource}.`,
            },
          ],
        });
      });

      it('returns JSON output when disconnecting all projects with --all --confirm-name', async () => {
        useResources();
        const resource = 'store-foo-bar-both-projects';
        mockDisconnectResourceFromAllProjects();

        client.setArgv(
          'integration-resource',
          'disconnect',
          resource,
          '--all',
          '--confirm-name',
          resource,
          '--format=json'
        );
        const exitCode = await integrationResourceCommand(client);
        expect(exitCode).toEqual(0);

        const jsonOutput = JSON.parse(client.stdout.getFullOutput());
        expect(jsonOutput).toEqual({
          resource,
          disconnected: true,
          projects: ['connected-project', 'other-project'],
          disconnectedProjects: [
            {
              id: 'prj_connected',
              name: 'connected-project',
              environments: ['production', 'preview', 'development'],
              environmentVariables: null,
              hasProductionDeployment: null,
              productionDeploymentCheck: 'not_checked',
            },
            {
              id: 'prj_otherProject',
              name: 'other-project',
              environments: ['production', 'preview', 'development'],
              environmentVariables: null,
              hasProductionDeployment: null,
              productionDeploymentCheck: 'not_checked',
            },
          ],
          // This fixture has no project route, so no lookup gives an answer.
          warnings: [
            {
              reason: 'incomplete_results',
              message:
                '2 projects were not checked for a production deployment: connected-project, other-project. If one has a production deployment, that deployment still has the old environment variable values.',
            },
          ],
          next: [
            {
              command: 'vercel list <PROJECT_ID> --environment production',
              argv: [
                'vercel',
                'list',
                '<PROJECT_ID>',
                '--environment',
                'production',
              ],
              when: 'Replace <PROJECT_ID> with the `id` of a project that has `productionDeploymentCheck: "not_checked"`, to list its production deployments',
            },
          ],
        });
      });

      it('should error when --format=json is used without an approval', async () => {
        const resource = 'store-acme-connected-project';

        client.setArgv(
          'integration-resource',
          'disconnect',
          resource,
          'connected-project',
          '--format=json'
        );
        const exitCode = await integrationResourceCommand(client);
        expect(exitCode).toEqual(2);
        await expect(client.stderr).toOutput(
          'Error: --json requires --confirm-name to skip confirmation prompts'
        );
      });

      it('should track --format option in telemetry', async () => {
        useResources();
        const resource = 'store-acme-connected-project';
        const project = 'connected-project';
        mockDisconnectResourceFromProject();

        client.setArgv(
          'integration-resource',
          'disconnect',
          resource,
          project,
          '--yes',
          '--format=json'
        );
        const exitCode = await integrationResourceCommand(client);
        expect(exitCode).toEqual(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'subcommand:disconnect',
            value: 'disconnect',
          },
          {
            key: 'option:format',
            value: 'json',
          },
          {
            key: 'argument:resource',
            value: '[REDACTED]',
          },
          {
            key: 'argument:project',
            value: '[REDACTED]',
          },
          {
            key: 'flag:yes',
            value: 'TRUE',
          },
          {
            key: 'approval',
            value: 'destructive:yes',
          },
        ]);
      });

      it('should error with an invalid format value', async () => {
        client.setArgv(
          'integration-resource',
          'disconnect',
          'acme',
          'project',
          '--yes',
          '--format=xml'
        );
        const exitCode = await integrationResourceCommand(client);
        expect(exitCode).toEqual(2);
        await expect(client.stderr).toOutput(
          'Error: Invalid output format: "xml"'
        );
      });
    });

    describe('approval', () => {
      const resource = 'store-acme-connected-project';
      const project = 'connected-project';
      let deleted: string[];

      beforeEach(() => {
        deleted = [];
        const teams = useTeams('team_dummy');
        client.config.currentTeam = Array.isArray(teams)
          ? teams[0].id
          : teams.teams[0].id;
        mockDisconnectResourceFromProject({
          onDelete(connectionId) {
            deleted.push(connectionId);
          },
        });
      });

      it('needs approval in non-interactive mode, with an error and exit 1 as before', async () => {
        useResources();
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'disconnect',
          resource,
          project,
          '--non-interactive'
        );

        expect(await integrationResourceCommand(client)).toEqual(1);
        expect(deleted).toEqual([]);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'confirmation_required',
          next: [
            {
              command: `vercel integration-resource disconnect ${resource} ${project} --non-interactive --confirm-name ${resource}`,
            },
          ],
        });
        expect(payload.next[0].command).not.toContain('--yes');
      });

      it('keeps --yes working for scripts, with a deprecation warning', async () => {
        useResources();
        client.stdin.isTTY = false;
        client.setArgv(
          'integration-resource',
          'disconnect',
          resource,
          project,
          '--yes'
        );

        expect(await integrationResourceCommand(client)).toEqual(0);
        expect(deleted).toEqual(['spc_1']);
        expect(client.stderr.getFullOutput()).toContain(
          `--yes is deprecated for this command. Use --confirm-name ${resource}.`
        );
      });

      it.each([
        [[]],
        [['--yes']],
      ])('stops an agent passing %j, naming the command to run', async flags => {
        useResources();
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'disconnect',
          resource,
          project,
          ...flags
        );

        expect(await integrationResourceCommand(client)).toEqual(2);
        expect(deleted).toEqual([]);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
          data: {
            consequence: 'destructive',
            kind: 'change',
            noun: 'resource',
            target: resource,
            effects: [
              `Disconnects project ${project} from resource ${resource} and removes the environment variables it added.`,
              'The resource and its data stay.',
            ],
          },
          next: [
            {
              command: `vercel integration-resource disconnect ${resource} ${project} --confirm-name ${resource}`,
            },
          ],
        });
      });

      it('names the linked project in the next step, so a rerun elsewhere acts on it', async () => {
        const cwd = setupUnitFixture('commands/integration/disconnect');
        client.cwd = cwd;
        useProject({ ...defaultProject, id: 'prj_connected', name: project });
        useResources();
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('integration-resource', 'disconnect', resource);

        expect(await integrationResourceCommand(client)).toEqual(2);
        expect(deleted).toEqual([]);
        expect(JSON.parse(client.stdout.getFullOutput()).next[0].command).toBe(
          `vercel integration-resource disconnect ${resource} ${project} --confirm-name ${resource}`
        );
      });

      it('disconnects for an agent with --confirm-name', async () => {
        useResources();
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'disconnect',
          resource,
          project,
          '--confirm-name',
          resource
        );

        expect(await integrationResourceCommand(client)).toEqual(0);
        expect(deleted).toEqual(['spc_1']);
      });

      it('changes nothing when --confirm-name names another resource', async () => {
        useResources();
        client.setArgv(
          'integration-resource',
          'disconnect',
          resource,
          project,
          '--confirm-name',
          'other'
        );

        expect(await integrationResourceCommand(client)).toEqual(2);
        expect(deleted).toEqual([]);
        expect(client.stderr.getFullOutput()).toContain(
          `--confirm-name is "other", not the resource name "${resource}". Nothing was changed.`
        );
      });

      it('checks the resource exists before asking for approval', async () => {
        useResources();
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'disconnect',
          'store-missing',
          project
        );

        expect(await integrationResourceCommand(client)).toEqual(1);
        expect(client.stdout.getFullOutput()).not.toContain(
          'confirmation_required'
        );
      });

      it("counts every connection's environment variables when disconnecting all", async () => {
        mockResources([
          {
            id: 'store_two',
            externalResourceId: 'ext_two',
            type: 'integration',
            name: 'two-connections',
            projectsMetadata: [
              {
                id: 'spc_1',
                projectId: 'prj_connected',
                name: project,
                environments: ['production'],
                environmentVariables: ['DATABASE_URL'],
              },
              {
                id: 'spc_2',
                projectId: 'prj_connected',
                name: project,
                environments: ['preview'],
                environmentVariables: [],
              },
            ],
          },
        ]);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'disconnect',
          'two-connections',
          '--all'
        );

        expect(await integrationResourceCommand(client)).toEqual(2);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload.data.effects[0]).toEqual(
          `Disconnects 1 project from resource two-connections and removes its environment variables: ${project}.`
        );
      });

      it('picks the resource with that ID over one with that name', async () => {
        const connection = (id: string) => ({
          id,
          projectId: 'prj_connected',
          name: project,
          environments: ['production'],
        });
        mockResources([
          {
            id: 'store_X',
            externalResourceId: 'ext_a',
            type: 'integration',
            name: 'alpha',
            projectsMetadata: [connection('spc_a')],
          },
          {
            id: 'store_other',
            externalResourceId: 'ext_b',
            type: 'integration',
            name: 'store_X',
            projectsMetadata: [connection('spc_b')],
          },
        ]);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'disconnect',
          'store_X',
          project
        );

        expect(await integrationResourceCommand(client)).toEqual(2);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload.data.target).toEqual('alpha');
        expect(payload.next[0].command).toContain('--confirm-name alpha');
      });

      it('names the resource by its ID when --confirm-name comes first', async () => {
        const name = 'x & calc.exe';
        mockResources([
          {
            id: 'store_hostile',
            externalResourceId: 'ext_hostile',
            type: 'integration',
            name,
            projectsMetadata: [
              {
                id: 'spc_h',
                projectId: 'prj_connected',
                name: project,
                environments: ['production'],
              },
            ],
          },
        ]);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'disconnect',
          '--confirm-name',
          name,
          name,
          project
        );

        expect(await integrationResourceCommand(client)).toEqual(2);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload.next[0].command).not.toContain('calc.exe');
        expect(payload.next[0].command).toEqual(
          `vercel integration-resource disconnect store_hostile ${project} --confirm-name store_hostile`
        );
      });

      it('names a resource with a free-form name by its ID', async () => {
        const name = 'x & calc.exe';
        mockResources([
          {
            id: 'store_hostile',
            externalResourceId: 'ext_hostile',
            type: 'integration',
            name,
            projectsMetadata: [
              {
                id: 'spc_h',
                projectId: 'prj_connected',
                name: project,
                environments: ['production'],
              },
            ],
          },
        ]);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('integration-resource', 'disconnect', name, project);

        expect(await integrationResourceCommand(client)).toEqual(2);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload.data.target).toEqual('store_hostile');
        expect(payload.next[0].command).toEqual(
          `vercel integration-resource disconnect store_hostile ${project} --confirm-name store_hostile`
        );
        expect(payload.next[0].command).not.toContain('calc.exe');
      });

      it('tracks the approval and redacts --confirm-name', async () => {
        useResources();
        client.setArgv(
          'integration-resource',
          'disconnect',
          resource,
          project,
          '--confirm-name',
          resource
        );

        expect(await integrationResourceCommand(client)).toEqual(0);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:disconnect', value: 'disconnect' },
          { key: 'argument:resource', value: '[REDACTED]' },
          { key: 'argument:project', value: '[REDACTED]' },
          { key: 'option:confirm-name', value: '[REDACTED]' },
          { key: 'approval', value: 'destructive:approved' },
        ]);
      });
    });

    describe('errors', () => {
      describe('without team', () => {
        it('should error when there is no team', async () => {
          client.setArgv('integration-resource', 'disconnect', 'acme');
          const exitCode = await integrationResourceCommand(client);
          expect(
            exitCode,
            'exit code for "integrationResourceCommand"'
          ).toEqual(1);
          await expect(client.stderr).toOutput('Error: Team not found.');
        });
      });

      describe('with team', () => {
        let team: Team;
        beforeEach(() => {
          const teams = useTeams('team_dummy');
          team = Array.isArray(teams) ? teams[0] : teams.teams[0];
          client.config.currentTeam = team.id;
          useResources();
        });

        it('should error when no arguments passed', async () => {
          client.setArgv('integration-resource', 'disconnect');
          const exitCodePromise = integrationResourceCommand(client);
          await expect(client.stderr).toOutput(
            'You must specify a resource. See `--help` for details.'
          );
          await expect(exitCodePromise).resolves.toEqual(2);
        });

        it('should error when more arguments than a resource and project are passed', async () => {
          client.setArgv('integration-resource', 'disconnect', 'a', 'b', 'c');
          const exitCodePromise = integrationResourceCommand(client);
          await expect(client.stderr).toOutput(
            'Error: Cannot specify more than one project at a time. Use `--all` to disconnect the specified resource from all projects.'
          );
          await expect(exitCodePromise).resolves.toEqual(1);
        });

        it('should error when passing both a specified project and the `--all` flag', async () => {
          client.setArgv(
            'integration-resource',
            'disconnect',
            'a',
            'b',
            '--all'
          );
          const exitCodePromise = integrationResourceCommand(client);
          await expect(client.stderr).toOutput(
            'Error: Cannot specify a project while using the `--all` option.'
          );
          await expect(exitCodePromise).resolves.toEqual(2);
        });
      });
    });
  });
});

function mockDisconnectResourceFromProject(options?: {
  error?: number;
  errorForConnectionId?: string;
  onDelete?: (connectionId: string) => void;
  onDeleteRequest?: (resourceId: string, connectionId: string) => void;
}): void {
  client.scenario.delete(
    '/:version/storage/stores/:resourceId/connections/:connectionId',
    (req, res) => {
      if (
        options?.error ||
        options?.errorForConnectionId === req.params.connectionId
      ) {
        res.status(options?.error ?? 500);
        res.end();
        return;
      }

      options?.onDeleteRequest?.(
        req.params.resourceId,
        req.params.connectionId
      );
      options?.onDelete?.(req.params.connectionId);
      res.status(200);
      res.end();
    }
  );
}

function mockResources(stores: Resource[]): void {
  client.scenario.get('/:version/storage/stores', (_req, res) => {
    res.json({ stores });
  });
}

function resourceWithMultipleProjectConnections(): Resource {
  const projectsMetadata: ResourceConnection[] = [
    {
      id: 'spc_qa',
      projectId: 'prj_connected',
      name: 'connected-project',
      environments: ['env_qa123'],
    },
    {
      id: 'spc_staging',
      projectId: 'prj_connected',
      name: 'connected-project',
      environments: ['env_staging456'],
    },
    {
      id: 'spc_other',
      projectId: 'prj_other',
      name: 'other-project',
      environments: ['production'],
    },
  ];
  return {
    id: 'store_multi_connection',
    externalResourceId: 'external_multi_connection',
    type: 'integration',
    name: 'store-multi-connection',
    status: 'available',
    projectsMetadata,
  };
}

function mockDisconnectResourceFromAllProjects(options?: {
  error?: number;
}): void {
  client.scenario.delete(
    '/:version/storage/stores/:resourceId/connections',
    (req, res) => {
      if (options?.error) {
        res.status(options.error);
        res.end();
        return;
      }

      res.status(200);
      res.end();
    }
  );
}

/**
 * Asserts that the preview is the only list of the projects before the
 * first prompt. A project name can also be in the warning sentence or in the
 * "Couldn't check" sentence, so this counts the list rows.
 */
function expectProjectsListedOnce(names: string[]): void {
  const beforePrompt = stripAnsi(client.stderr.getFullOutput()).split(
    '? Disconnect '
  )[0];
  expect(beforePrompt).not.toContain(
    'The following projects will be disconnected:'
  );
  const rows = beforePrompt.split(/\r?\n/).map(line => line.trim());
  for (const name of names) {
    expect(
      rows.filter(row => row === name || row.startsWith(`${name} (`))
    ).toHaveLength(1);
  }
}
