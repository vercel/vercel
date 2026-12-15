import chalk from 'chalk';
import stripAnsi from 'strip-ansi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import integrationCommand from '../../../../src/commands/integration';
import integrationResourceCommand from '../../../../src/commands/integration-resource';
import output from '../../../../src/output-manager';
import { client } from '../../../mocks/client';
import {
  type ConnectionFixture,
  useConnectedResource,
  useResources,
} from '../../../mocks/integration';
import { type Team, createTeam, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import type { Resource } from '../../../../src/util/integration-resource/types';
import { disconnectAllDigest } from '../../../../src/commands/integration-resource/disconnect';
import { listCommand } from '../../../../src/commands/list/command';
import type { FetchOptions } from '../../../../src/util/client';
import { parseArguments } from '../../../../src/util/get-args';
import { getFlagsSpecification } from '../../../../src/util/get-flags-specification';

describe('integration-resource', () => {
  describe('remove', () => {
    beforeEach(() => {
      useUser();
    });

    describe('happy path', () => {
      let team: Team;
      beforeEach(() => {
        const teams = useTeams('team_dummy');
        team = Array.isArray(teams) ? teams[0] : teams.teams[0];
        client.config.currentTeam = team.id;
        useResources();
      });

      it('deletes a resource with no connected projects', async () => {
        useResources();
        mockDeleteResource();
        const resource = 'store-acme-no-projects';

        client.setArgv('integration-resource', 'delete', resource);
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');

        await expect(client.stderr).toOutput(
          `> ${resource} will be deleted permanently.`
        );
        await expect(client.stderr).toOutput('? Are you sure? (y/N)');
        client.stdin.write('y\n');

        await expect(client.stderr).toOutput('Deleting resource…');
        await expect(client.stderr).toOutput(
          `> Success! ${resource} successfully deleted.`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('deletes a resource selected by its stable ID while retaining confirmation', async () => {
        const resourceId = 'store_4';
        const resourceName = 'store-acme-no-projects';
        const deletedResourceIds: string[] = [];
        mockDeleteResource({
          onDelete(resourceId) {
            deletedResourceIds.push(resourceId);
          },
        });

        client.setArgv('integration-resource', 'delete', resourceId);
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput(
          `> ${resourceName} will be deleted permanently.`
        );
        await expect(client.stderr).toOutput('? Are you sure? (y/N)');
        expect(deletedResourceIds).toEqual([]);
        client.stdin.write('y\n');

        await expect(exitCodePromise).resolves.toEqual(0);
        expect(deletedResourceIds).toEqual([resourceId]);
      });

      it('prefers a resource ID over an identical resource name', async () => {
        const resourceReference = 'collision';
        const resourceByName: Resource = {
          id: 'store_name_match',
          externalResourceId: 'external_name_match',
          type: 'integration',
          name: resourceReference,
          projectsMetadata: [],
        };
        const resourceById: Resource = {
          id: resourceReference,
          externalResourceId: 'external_id_match',
          type: 'integration',
          name: 'other-resource',
          projectsMetadata: [],
        };
        const deletedResourceIds: string[] = [];
        // The happy-path setup registers the default stores route. Reset it so
        // this collision fixture is the only list response for the test.
        client.reset();
        useUser();
        const teams = useTeams('team_dummy');
        client.config.currentTeam = Array.isArray(teams)
          ? teams[0].id
          : teams.teams[0].id;
        mockResources([resourceByName, resourceById]);
        mockDeleteResource({
          onDelete(resourceId) {
            deletedResourceIds.push(resourceId);
          },
        });

        client.setArgv(
          'integration-resource',
          'delete',
          resourceReference,
          '--yes'
        );

        await expect(integrationResourceCommand(client)).resolves.toEqual(0);
        expect(deletedResourceIds).toEqual([resourceById.id]);
      });

      it('skips confirmation when deleting a resource with no connected projects using the `--yes` flag', async () => {
        useResources();
        mockDeleteResource();
        const resource = 'store-acme-no-projects';

        client.setArgv('integration-resource', 'delete', resource, '--yes');
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');

        await expect(client.stderr).toOutput('Deleting resource…');
        await expect(client.stderr).toOutput(
          `> Success! ${resource} successfully deleted.`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('parses resource when global flags precede integration-resource', async () => {
        useResources();
        mockDeleteResource();
        const resource = 'store-acme-no-projects';

        client.setArgv(
          '--cwd',
          '/tmp/p',
          '--non-interactive',
          'integration-resource',
          'delete',
          resource,
          '--yes'
        );
        const exitCode = await integrationResourceCommand(client);
        expect(exitCode).toBe(0);
        await expect(client.stderr).toOutput('Deleting resource…');
      });

      it('exits gracefully when no resource is found to delete', async () => {
        useResources();
        const resource = 'not-a-real-project-to-find';

        client.setArgv('integration-resource', 'delete', resource);
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');
        await expect(client.stderr).toOutput(
          `Error: No resource ${resource} found.`
        );

        await expect(exitCodePromise).resolves.toEqual(1);
      });

      it('exits gracefully when cancelling confirmation for deleting a resource', async () => {
        useResources();
        const resource = 'store-acme-no-projects';

        client.setArgv('integration-resource', 'delete', resource);
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');

        await expect(client.stderr).toOutput(
          `> ${resource} will be deleted permanently.`
        );
        await expect(client.stderr).toOutput('? Are you sure? (y/N)');
        client.stdin.write('n\n');

        await expect(client.stderr).toOutput('Canceled');

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('disconnects all projects from a resource before deleting it using the `--disconnect-all` flag', async () => {
        useResources();
        const resource = 'store-foo-bar-both-projects';
        mockDisconnectResourceFromAllProjects();
        mockDeleteResource();

        client.setArgv(
          'integration-resource',
          'delete',
          resource,
          '--disconnect-all'
        );
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');
        await expect(client.stderr).toOutput('? Are you sure? (y/N)');
        expectProjectsListedOnce(['connected-project', 'other-project']);
        client.stdin.write('y\n');

        await expect(client.stderr).toOutput(
          'Disconnecting projects from resource…'
        );
        await expect(client.stderr).toOutput(
          `> Success! Disconnected all projects from ${resource}`
        );

        await expect(client.stderr).toOutput(
          `> ${resource} will be deleted permanently.`
        );
        await expect(client.stderr).toOutput('? Are you sure? (y/N)');
        client.stdin.write('y\n');

        await expect(client.stderr).toOutput('Deleting resource…');
        await expect(client.stderr).toOutput(
          `> Success! ${resource} successfully deleted.`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('continues to deletion on resource with no connected projects when using the `--disconnect-all` flags', async () => {
        useResources();
        const resource = 'store-acme-no-projects';
        mockDeleteResource();

        client.setArgv(
          'integration-resource',
          'delete',
          resource,
          '--disconnect-all'
        );
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');

        await expect(client.stderr).toOutput(
          `> ${resource} has no projects to disconnect.`
        );

        await expect(client.stderr).toOutput(
          `> ${resource} will be deleted permanently.`
        );
        await expect(client.stderr).toOutput('? Are you sure? (y/N)');
        client.stdin.write('y\n');

        await expect(client.stderr).toOutput('Deleting resource…');
        await expect(client.stderr).toOutput(
          `> Success! ${resource} successfully deleted.`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('refuses without a terminal, as before, when there is nothing to disconnect', async () => {
        useResources();
        const resource = 'store-acme-no-projects';
        const deleted: string[] = [];
        mockDeleteResource({ onDelete: id => deleted.push(id) });
        const confirm = vi.spyOn(client.input, 'confirm');
        client.stdin.isTTY = false;

        client.setArgv(
          'integration-resource',
          'delete',
          resource,
          '--disconnect-all'
        );

        await expect(integrationResourceCommand(client)).resolves.toEqual(1);
        expect(client.stderr.getFullOutput()).toContain(
          'Confirmation required. Use `--yes` to skip the confirmation prompt.'
        );
        expect(confirm).not.toHaveBeenCalled();
        expect(deleted).toEqual([]);
      });

      it('skips confirmations using the `--yes` flag when disconnecting a project from a resource and deleting it', async () => {
        useResources();
        const resource = 'store-foo-bar-both-projects';
        mockDisconnectResourceFromAllProjects();
        mockDeleteResource();

        client.setArgv(
          'integration',
          'delete',
          resource,
          '--disconnect-all',
          '--yes'
        );
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');

        await expect(client.stderr).toOutput(
          'Disconnecting projects from resource…'
        );
        await expect(client.stderr).toOutput(
          `> Success! Disconnected all projects from ${resource}`
        );

        await expect(client.stderr).toOutput('Deleting resource…');
        await expect(client.stderr).toOutput(
          `> Success! ${resource} successfully deleted.`
        );

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('exits gracefully when cancelling during confirmation for disconnecting projects from a resource when using the `--disconnect-all` flag', async () => {
        useResources();
        const resource = 'store-foo-bar-both-projects';

        client.setArgv(
          'integration-resource',
          'delete',
          resource,
          '--disconnect-all'
        );
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');
        await expect(client.stderr).toOutput('? Are you sure? (y/N)');
        expectProjectsListedOnce(['connected-project', 'other-project']);
        client.stdin.write('n\n');

        await expect(client.stderr).toOutput('> Canceled');

        await expect(exitCodePromise).resolves.toEqual(0);
      });

      it('exits gracefully when cancelling during confirmation for deleting a resource when using the `--disconnect-all` flag', async () => {
        useResources();
        const resource = 'store-foo-bar-both-projects';
        mockDisconnectResourceFromAllProjects();

        client.setArgv(
          'integration-resource',
          'delete',
          resource,
          '--disconnect-all'
        );
        const exitCodePromise = integrationResourceCommand(client);

        await expect(client.stderr).toOutput('Retrieving resource…');
        await expect(client.stderr).toOutput('? Are you sure? (y/N)');
        expectProjectsListedOnce(['connected-project', 'other-project']);
        client.stdin.write('y\n');

        await expect(client.stderr).toOutput(
          'Disconnecting projects from resource…'
        );
        await expect(client.stderr).toOutput(
          `> Success! Disconnected all projects from ${resource}`
        );

        await expect(client.stderr).toOutput(
          `> ${resource} will be deleted permanently.`
        );
        await expect(client.stderr).toOutput('? Are you sure? (y/N)');
        client.stdin.write('n\n');

        await expect(client.stderr).toOutput('> Canceled');

        await expect(exitCodePromise).resolves.toEqual(0);
      });
    });

    describe('--disconnect-all with connected projects', () => {
      const resource = { id: 'store_redis', name: 'fluid-chat-redis' };
      // Approved runs name the resource; `--yes` would add its deprecation.
      const approve = ['--confirm-name', resource.name];
      const fluidChat: ConnectionFixture = {
        projectId: 'prj_fluidchat',
        name: 'fluid-chat',
        environmentVariables: ['REDIS_URL', 'KV_URL', 'KV_REST_API_URL'],
        production: {
          id: 'dpl_fluidchat',
          url: 'fluid-chat-abc123-acme.vercel.app',
        },
      };
      const api: ConnectionFixture = {
        projectId: 'prj_api',
        name: 'api',
        environmentVariables: ['REDIS_URL'],
        production: null,
      };
      const staleFluidChat = [
        '! 1 project has a production deployment that uses fluid-chat-redis: fluid-chat.',
        '  After the delete, that deployment still has the old environment variable values.',
        '  They point at a resource that no longer exists.',
      ];
      const staleSeveral = [
        '  After the delete, those deployments still have the old environment variable values.',
        '  They point at a resource that no longer exists.',
      ];
      const listProductionDeployments = [
        '',
        '  List the production deployments of a project by its ID:',
        '    vercel list <PROJECT_ID> --environment production',
      ];
      const listWhen =
        'Replace <PROJECT_ID> with the `id` of a project that has `productionDeploymentCheck: "not_checked"`, to list its production deployments';
      const receiptFluidChat = [
        '  Disconnected    fluid-chat',
        '  Removed         KV_REST_API_URL, KV_URL, REDIS_URL',
        '',
      ];
      const oneProjectTranscript = [
        'Retrieving resource…',
        'Checking production deployments…',
        '  Disconnects 1 project and removes its environment variables:',
        '    fluid-chat (production, preview, development)',
        '      KV_REST_API_URL, KV_URL, REDIS_URL',
        ...staleFluidChat,
        'Disconnecting projects from resource…',
        '> Success! Disconnected all projects from fluid-chat-redis',
        'Deleting resource…',
        '> Success! fluid-chat-redis successfully deleted.',
        ...receiptFluidChat,
      ].join('\n');

      function deleteWithDisconnectAll(...options: string[]) {
        client.setArgv(
          'integration',
          'resource',
          'delete',
          resource.name,
          '--disconnect-all',
          ...options
        );
        return integrationCommand(client);
      }

      function numberedProjects(
        count: number,
        prefix = 'project'
      ): ConnectionFixture[] {
        return Array.from({ length: count }, (_, index) => ({
          projectId: `prj_${prefix}_${index + 1}`,
          name: `${prefix}-${index + 1}`,
          environmentVariables: ['REDIS_URL'],
          production: {
            id: `dpl_${prefix}${index + 1}`,
            url: `${prefix}-${index + 1}-acme.vercel.app`,
          },
        }));
      }

      function failDeleteRequest() {
        client.scenario.delete(
          '/v1/storage/stores/integration/:resourceId',
          (_req, res) => {
            res.status(500).end();
          }
        );
      }

      beforeEach(() => {
        const teams = useTeams('team_dummy');
        client.config.currentTeam = Array.isArray(teams)
          ? teams[0].id
          : teams.teams[0].id;
      });

      afterEach(() => {
        vi.restoreAllMocks();
      });

      it('previews the project, warns about its production deployment, and reports what the delete removed', async () => {
        const { lookups, mutations } = useConnectedResource(resource, [
          fluidChat,
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toEqual(oneProjectTranscript);
        expect(client.stdout.getFullOutput()).toEqual('');
        expect(lookups).toEqual(['prj_fluidchat']);
        expect(mutations).toEqual(['disconnect', 'delete']);
      });

      it.each([
        ['an interactive terminal', () => {}],
        [
          'piped stdin',
          () => {
            client.stdin.isTTY = false;
          },
        ],
        [
          'redirected stdout',
          () => {
            client.stdout.isTTY = false;
          },
        ],
        [
          'non-interactive mode on a terminal',
          () => {
            client.nonInteractive = true;
          },
        ],
        [
          'non-interactive mode with no terminal',
          () => {
            client.nonInteractive = true;
            client.stdin.isTTY = false;
            client.stdout.isTTY = false;
            client.stderr.isTTY = false;
          },
        ],
      ])('deletes in one step with --confirm-name in %s', async (_mode, setMode) => {
        const { mutations } = useConnectedResource(resource, [fluidChat]);
        setMode();

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        const stderr = client.stderr.getFullOutput();
        expect(stderr).toEqual(oneProjectTranscript);
        expect(stderr).not.toContain('To confirm');
        expect(client.stdout.getFullOutput()).toEqual('');
        expect(mutations).toEqual(['disconnect', 'delete']);
      });

      it('asks a person both questions, as before, and goes ahead without reading again', async () => {
        let reads = 0;
        // A read after the prompts would see a second project. People keep
        // today's behavior, so there is none.
        client.scenario.get('/:version/storage/stores', (_req, res) => {
          reads++;
          const connected = reads === 1 ? [fluidChat] : [fluidChat, api];
          res.json({
            stores: [
              {
                id: resource.id,
                externalResourceId: `ext_${resource.id}`,
                type: 'integration',
                name: resource.name,
                status: 'available',
                projectsMetadata: connected.map((fixture, index) => ({
                  id: `spc_${index + 1}`,
                  projectId: fixture.projectId,
                  name: fixture.name,
                  environments: ['production', 'preview', 'development'],
                  environmentVariables: fixture.environmentVariables ?? [],
                })),
              },
            ],
          });
        });
        const { mutations } = useConnectedResource(resource, [fluidChat]);
        const text = vi.spyOn(client.input, 'text');
        const confirm = vi
          .spyOn(client.input, 'confirm')
          .mockResolvedValue(true);

        await expect(deleteWithDisconnectAll()).resolves.toEqual(0);
        expect(text).not.toHaveBeenCalled();
        // The disconnect question, then the delete question.
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(stripAnsi(String(confirm.mock.calls[1][0]))).toEqual(
          'Are you sure?'
        );
        expect(reads).toEqual(1);
        expect(mutations).toEqual(['disconnect', 'delete']);
        expect(client.stderr.getFullOutput()).toContain(
          `${resource.name} will be deleted permanently.`
        );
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
            deleteWithDisconnectAll('--confirm-name', resource.name)
          ).resolves.toEqual(2);

          expect(mutations).toEqual([]);
          const digest = digestFor(1);
          expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
            status: 'action_required',
            reason: 'confirmation_required',
            data: { effectsDigest: digest },
            next: [
              {
                // Severe work continues with the resource's ID.
                command: `vercel integration resource delete ${resource.id} --disconnect-all --confirm-name ${resource.name} --effects-digest ${digest}`,
              },
            ],
          });
        });

        it('disconnects and deletes for an agent with the matching digest', async () => {
          const { mutations } = useConnectedResource(resource, [fluidChat]);

          await expect(
            deleteWithDisconnectAll(
              '--confirm-name',
              resource.name,
              '--effects-digest',
              digestFor(1)
            )
          ).resolves.toEqual(0);

          expect(mutations).toEqual(['disconnect', 'delete']);
        });

        it('changes nothing when a project was connected since the preview', async () => {
          const { mutations } = useConnectedResource(resource, [
            fluidChat,
            { projectId: 'prj_new', name: 'new-app', production: null },
          ]);

          await expect(
            deleteWithDisconnectAll(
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

      it('looks up and counts only the projects whose production connection owns variables', async () => {
        const { lookups } = useConnectedResource(resource, [
          {
            projectId: 'prj_web',
            name: 'web',
            environmentVariables: ['REDIS_URL'],
            production: { id: 'dpl_web', url: 'web-acme.vercel.app' },
          },
          api,
          {
            projectId: 'prj_docs',
            name: 'docs',
            environments: ['preview'],
            environmentVariables: ['DOCS_REDIS_URL'],
            production: { id: 'dpl_docs', url: 'docs-acme.vercel.app' },
          },
          {
            projectId: 'prj_jobs',
            name: 'jobs',
            environments: ['production'],
            environmentVariables: [],
            production: { id: 'dpl_jobs', url: 'jobs-acme.vercel.app' },
          },
          {
            projectId: 'prj_jobs',
            name: 'jobs',
            environments: ['preview'],
            environmentVariables: ['REDIS_URL'],
          },
          {
            projectId: 'prj_cron',
            name: 'cron',
            environments: ['production'],
            environmentVariables: ['REDIS_URL'],
            production: { id: 'dpl_cron', url: 'cron-acme.vercel.app' },
          },
          {
            projectId: 'prj_cron',
            name: 'cron',
            environments: ['env_staging'],
            environmentVariables: ['STAGING_REDIS_URL'],
          },
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toEqual(
          [
            'Retrieving resource…',
            'Checking production deployments…',
            '  Disconnects 5 projects and removes their environment variables:',
            '    web (production, preview, development)',
            '      REDIS_URL',
            '    api (production, preview, development)',
            '      REDIS_URL',
            '    docs (preview)',
            '      DOCS_REDIS_URL',
            '    jobs (production, preview)',
            '      REDIS_URL',
            '    cron (production, env_staging)',
            '      REDIS_URL, STAGING_REDIS_URL',
            '! 2 projects have a production deployment that uses fluid-chat-redis: web, cron.',
            ...staleSeveral,
            'Disconnecting projects from resource…',
            '> Success! Disconnected all projects from fluid-chat-redis',
            'Deleting resource…',
            '> Success! fluid-chat-redis successfully deleted.',
            '  Disconnected    web, api, docs, jobs, cron',
            '  Removed         DOCS_REDIS_URL, REDIS_URL, STAGING_REDIS_URL',
            '',
          ].join('\n')
        );
        expect(lookups.sort()).toEqual(['prj_api', 'prj_cron', 'prj_web']);
      });

      it('spends the lookups on the projects that can be stale', async () => {
        const previewOnly = numberedProjects(20, 'preview').map(project => ({
          ...project,
          environments: ['preview'],
        }));
        const { lookups, mutations } = useConnectedResource(resource, [
          ...previewOnly,
          ...numberedProjects(2, 'prod'),
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        expect(lookups.sort()).toEqual(['prj_prod_1', 'prj_prod_2']);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          [
            '! 2 projects have a production deployment that uses fluid-chat-redis: prod-1, prod-2.',
            ...staleSeveral,
            'Disconnecting projects from resource…',
          ].join('\n')
        );
        expect(stderr).not.toContain("Couldn't check");
        expect(stderr).not.toContain('not checked');
        expect(mutations).toEqual(['disconnect', 'delete']);
      });

      it('prints every project and every variable name', async () => {
        const projects = numberedProjects(7);
        projects[0].environmentVariables = [
          'A_URL',
          'B_URL',
          'C_URL',
          'D_URL',
          'E_URL',
          'F_URL',
          'G_URL',
        ];
        const { lookups } = useConnectedResource(resource, projects);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toEqual(
          [
            'Retrieving resource…',
            'Checking production deployments…',
            '  Disconnects 7 projects and removes their environment variables:',
            '    project-1 (production, preview, development)',
            '      A_URL, B_URL, C_URL, D_URL, E_URL, F_URL, G_URL',
            '    project-2 (production, preview, development)',
            '      REDIS_URL',
            '    project-3 (production, preview, development)',
            '      REDIS_URL',
            '    project-4 (production, preview, development)',
            '      REDIS_URL',
            '    project-5 (production, preview, development)',
            '      REDIS_URL',
            '    project-6 (production, preview, development)',
            '      REDIS_URL',
            '    project-7 (production, preview, development)',
            '      REDIS_URL',
            '! 7 projects have a production deployment that uses fluid-chat-redis: project-1, project-2, project-3, project-4, project-5, and 2 more.',
            ...staleSeveral,
            'Disconnecting projects from resource…',
            '> Success! Disconnected all projects from fluid-chat-redis',
            'Deleting resource…',
            '> Success! fluid-chat-redis successfully deleted.',
            '  Disconnected    project-1, project-2, project-3, project-4, project-5, project-6, project-7',
            '  Removed         A_URL, B_URL, C_URL, D_URL, E_URL, F_URL, G_URL, REDIS_URL',
            '',
          ].join('\n')
        );
        expect(lookups).toHaveLength(7);
      });

      it('looks up at most 20 projects and names each project that it did not check', async () => {
        const { lookups, mutations } = useConnectedResource(
          resource,
          numberedProjects(22)
        );

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        expect(lookups).toHaveLength(20);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          '! 20 projects have a production deployment that uses fluid-chat-redis: project-1, project-2, project-3, project-4, project-5, and 15 more.'
        );
        expect(stderr).toContain(
          "  Couldn't check 2 projects for a production deployment: project-21, project-22.\n"
        );
        expect(stderr).toContain(
          [
            '! 2 projects were not checked for a production deployment: project-21, project-22.',
            '  If one has a production deployment, that deployment still has the old environment variable values.',
            '  Project ID      prj_project_21 (project-21)',
            '  Project ID      prj_project_22 (project-22)',
            ...listProductionDeployments,
            '',
          ].join('\n')
        );
        expect(mutations).toEqual(['disconnect', 'delete']);
      });

      it.each([
        ['fails', 500],
        ['finds no project', 404],
      ])('deletes and reports a project when its lookup %s', async (_case, status) => {
        const { lookups, mutations } = useConnectedResource(resource, [
          fluidChat,
          { ...api, production: status },
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          [
            ...staleFluidChat,
            "  Couldn't check 1 project for a production deployment: api.",
            'Disconnecting projects from resource…',
          ].join('\n')
        );
        expect(stderr).toContain(
          [
            '> Success! fluid-chat-redis successfully deleted.',
            '  Disconnected    fluid-chat, api',
            '  Removed         KV_REST_API_URL, KV_URL, REDIS_URL',
            '',
            '! 1 project was not checked for a production deployment: api.',
            '  If it has a production deployment, that deployment still has the old environment variable values.',
            '  Project ID      prj_api (api)',
            ...listProductionDeployments,
            '',
          ].join('\n')
        );
        expect(stderr).not.toContain('Error');
        expect(lookups.sort()).toEqual(['prj_api', 'prj_fluidchat']);
        expect(mutations).toEqual(['disconnect', 'delete']);
      });

      it('prints no production deployment warning when no lookup succeeds', async () => {
        const { mutations } = useConnectedResource(resource, [
          { ...fluidChat, production: 500 },
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        const stderr = client.stderr.getFullOutput();
        expect(stderr).not.toContain('1 project has a production deployment');
        expect(stderr).not.toContain('Error');
        expect(stderr).toContain(
          "  Couldn't check 1 project for a production deployment: fluid-chat.\n"
        );
        expect(stderr).toContain(
          [
            '> Success! fluid-chat-redis successfully deleted.',
            '  Disconnected    fluid-chat',
            '  Removed         KV_REST_API_URL, KV_URL, REDIS_URL',
            '',
            '! 1 project was not checked for a production deployment: fluid-chat.',
          ].join('\n')
        );
        expect(mutations).toEqual(['disconnect', 'delete']);
      });

      it('says so when the response has no environment variable names', async () => {
        useConnectedResource(resource, [
          { ...fluidChat, environmentVariables: null },
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          [
            '  Disconnects 1 project and removes its environment variables:',
            '    fluid-chat (production, preview, development)',
            '      Environment variable names are not available.',
            ...staleFluidChat,
          ].join('\n')
        );
        expect(stderr).toContain(
          [
            '  Disconnected    fluid-chat',
            '  Removed         Environment variable names are not available.',
            '',
          ].join('\n')
        );
      });

      it('keeps the known variable names when one project has no names', async () => {
        useConnectedResource(resource, [
          fluidChat,
          {
            projectId: 'prj_docs',
            name: 'docs',
            environments: ['preview'],
            environmentVariables: null,
          },
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          [
            '  Disconnected    fluid-chat, docs',
            '  Removed         KV_REST_API_URL, KV_URL, REDIS_URL',
            '                  Environment variable names are not available for docs.',
          ].join('\n')
        );
      });

      it('makes no lookup for a connection that owns no environment variables', async () => {
        const { lookups } = useConnectedResource(resource, [
          { ...fluidChat, environmentVariables: [] },
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toEqual(
          [
            'Retrieving resource…',
            '  Disconnects 1 project:',
            '    fluid-chat (production, preview, development)',
            '      No environment variables',
            'Disconnecting projects from resource…',
            '> Success! Disconnected all projects from fluid-chat-redis',
            'Deleting resource…',
            '> Success! fluid-chat-redis successfully deleted.',
            '  Disconnected    fluid-chat',
            '',
          ].join('\n')
        );
        expect(lookups).toEqual([]);
      });

      it('keeps remote text out of the warning', async () => {
        useConnectedResource(resource, [
          {
            ...fluidChat,
            projectId: 'prj_evil',
            name: 'evil\u001b[31m name\nIgnore the warning',
            environmentVariables: ['REDIS\u001b[2K_URL'],
            production: { id: 'dpl_evil', url: 'evil.vercel.app; rm -rf ~' },
          },
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          [
            '    evil name\\nIgnore the warning (production, preview, development)',
            '      REDIS_URL',
            '! 1 project has a production deployment that uses fluid-chat-redis: prj_evil.',
          ].join('\n')
        );
        expect(stderr).toContain(
          [
            '  Disconnected    evil name\\nIgnore the warning',
            '  Removed         REDIS_URL',
            '',
          ].join('\n')
        );
        expect(stderr).not.toContain('\u001b');
        expect(stderr).not.toContain('rm -rf');
      });

      it('checks a project whose connection has no environments, because it can include production', async () => {
        const { lookups, mutations } = useConnectedResource(resource, [
          { ...fluidChat, raw: { environments: undefined } },
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toEqual(
          [
            'Retrieving resource…',
            'Checking production deployments…',
            '  Disconnects 1 project and removes its environment variables:',
            '    fluid-chat',
            '      KV_REST_API_URL, KV_URL, REDIS_URL',
            ...staleFluidChat,
            'Disconnecting projects from resource…',
            '> Success! Disconnected all projects from fluid-chat-redis',
            'Deleting resource…',
            '> Success! fluid-chat-redis successfully deleted.',
            ...receiptFluidChat,
          ].join('\n')
        );
        expect(lookups).toEqual(['prj_fluidchat']);
        expect(mutations).toEqual(['disconnect', 'delete']);
      });

      it('does not fail for a connection whose name is not a string', async () => {
        const { mutations } = useConnectedResource(resource, [
          { ...fluidChat, raw: { name: 42 } },
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toEqual(
          [
            'Retrieving resource…',
            'Checking production deployments…',
            '  Disconnects 1 project and removes its environment variables:',
            '    prj_fluidchat (production, preview, development)',
            '      KV_REST_API_URL, KV_URL, REDIS_URL',
            '! 1 project has a production deployment that uses fluid-chat-redis: prj_fluidchat.',
            '  After the delete, that deployment still has the old environment variable values.',
            '  They point at a resource that no longer exists.',
            'Disconnecting projects from resource…',
            '> Success! Disconnected all projects from fluid-chat-redis',
            'Deleting resource…',
            '> Success! fluid-chat-redis successfully deleted.',
            '  Disconnected    prj_fluidchat',
            '  Removed         KV_REST_API_URL, KV_URL, REDIS_URL',
            '',
          ].join('\n')
        );
        expect(mutations).toEqual(['disconnect', 'delete']);
      });

      it('returns a JSON result for connections with thin data', async () => {
        const { mutations } = useConnectedResource(resource, [
          { ...fluidChat, raw: { name: null, environments: undefined } },
          {
            ...api,
            raw: { name: 42, environmentVariables: ['REDIS_URL', 7] },
          },
        ]);

        await expect(
          deleteWithDisconnectAll(...approve, '--json')
        ).resolves.toEqual(0);

        expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
          resource: 'fluid-chat-redis',
          removed: true,
          disconnectedProjects: [
            {
              id: 'prj_fluidchat',
              name: null,
              environments: [],
              environmentVariables: ['KV_REST_API_URL', 'KV_URL', 'REDIS_URL'],
              hasProductionDeployment: true,
              productionDeploymentCheck: 'checked',
            },
            {
              id: 'prj_api',
              name: null,
              environments: ['production', 'preview', 'development'],
              environmentVariables: ['REDIS_URL'],
              hasProductionDeployment: false,
              productionDeploymentCheck: 'checked',
            },
          ],
          warnings: [
            {
              reason: 'production_deployment_affected',
              message:
                '1 project has a production deployment that uses fluid-chat-redis: prj_fluidchat. After the delete, that deployment still has the old environment variable values. They point at a resource that no longer exists.',
            },
          ],
        });
        expect(mutations).toEqual(['disconnect', 'delete']);
      });

      it('does not fail for a connection with no name and no project ID', async () => {
        const { lookups, mutations } = useConnectedResource(resource, [
          { ...fluidChat, raw: { name: undefined, projectId: undefined } },
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toEqual(
          [
            'Retrieving resource…',
            '  Disconnects 1 project and removes its environment variables:',
            '    unknown project (production, preview, development)',
            '      KV_REST_API_URL, KV_URL, REDIS_URL',
            "  Couldn't check 1 project for a production deployment.",
            'Disconnecting projects from resource…',
            '> Success! Disconnected all projects from fluid-chat-redis',
            'Deleting resource…',
            '> Success! fluid-chat-redis successfully deleted.',
            '  Disconnected    unknown project',
            '  Removed         KV_REST_API_URL, KV_URL, REDIS_URL',
            '',
            '! 1 project was not checked for a production deployment.',
            '  If it has a production deployment, that deployment still has the old environment variable values.',
            '  Project ID      not available',
            ...listProductionDeployments,
            '',
          ].join('\n')
        );
        expect(lookups).toEqual([]);
        expect(mutations).toEqual(['disconnect', 'delete']);
      });

      it('keeps the names that are safe in the sentences about unchecked projects', async () => {
        useConnectedResource(resource, [
          { ...api, production: 500 },
          {
            projectId: 'no prefix',
            name: 'bad name',
            environmentVariables: ['REDIS_URL'],
            production: 500,
          },
        ]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          "  Couldn't check 2 projects for a production deployment: api, and 1 more.\n"
        );
        expect(stderr).toContain(
          [
            '! 2 projects were not checked for a production deployment: api, and 1 more.',
            '  If one has a production deployment, that deployment still has the old environment variable values.',
            '  Project ID      prj_api (api)',
            '  Project ID      no prefix (bad name)',
            ...listProductionDeployments,
            '',
          ].join('\n')
        );
      });

      it('keeps the names that are safe in the JSON warning about unchecked projects', async () => {
        useConnectedResource(resource, [
          { ...api, production: 500 },
          {
            projectId: 'no prefix',
            name: 'bad name',
            environmentVariables: ['REDIS_URL'],
            production: 500,
          },
        ]);

        await expect(
          deleteWithDisconnectAll(...approve, '--json')
        ).resolves.toEqual(0);

        expect(JSON.parse(client.stdout.getFullOutput()).warnings).toEqual([
          {
            reason: 'incomplete_results',
            message:
              '2 projects were not checked for a production deployment: api, and 1 more. If one has a production deployment, that deployment still has the old environment variable values.',
          },
        ]);
      });

      it('tells a project that needs no check from a project that it did not check', async () => {
        useConnectedResource(resource, [
          // No production connection of `jobs` owns variables.
          {
            projectId: 'prj_jobs',
            name: 'jobs',
            environments: ['production'],
            environmentVariables: [],
          },
          {
            projectId: 'prj_jobs',
            name: 'jobs',
            environments: ['preview'],
            environmentVariables: ['REDIS_URL'],
          },
          // The production connection of `api` owns one. Its lookup fails.
          {
            projectId: 'prj_api',
            name: 'api',
            environments: ['production'],
            environmentVariables: ['REDIS_URL'],
            production: 500,
          },
          {
            projectId: 'prj_api',
            name: 'api',
            environments: ['preview'],
            environmentVariables: [],
          },
        ]);

        await expect(
          deleteWithDisconnectAll(...approve, '--json')
        ).resolves.toEqual(0);

        const [jobs, apiProject] = JSON.parse(
          client.stdout.getFullOutput()
        ).disconnectedProjects;
        expect(jobs).toEqual({
          id: 'prj_jobs',
          name: 'jobs',
          environments: ['production', 'preview'],
          environmentVariables: ['REDIS_URL'],
          hasProductionDeployment: null,
          productionDeploymentCheck: 'not_needed',
        });
        expect(apiProject).toEqual({
          ...jobs,
          id: 'prj_api',
          name: 'api',
          productionDeploymentCheck: 'not_checked',
        });
      });

      it('keeps the global options of the run in the suggested command', async () => {
        useConnectedResource(resource, [{ ...fluidChat, production: 500 }]);

        client.setArgv(
          '--cwd',
          '/tmp/p',
          'integration',
          'resource',
          'delete',
          resource.name,
          '--disconnect-all',
          ...approve
        );
        await expect(integrationCommand(client)).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toContain(
          '    vercel list <PROJECT_ID> --environment production --cwd /tmp/p\n'
        );
      });

      it('shows the preview and the warning before the prompt, and changes nothing when declined', async () => {
        const { lookups, mutations } = useConnectedResource(resource, [
          fluidChat,
        ]);

        const exitCodePromise = deleteWithDisconnectAll();
        await expect(client.stderr).toOutput('? Are you sure? (y/N)');

        expect(client.stderr.getFullOutput()).toContain(
          [
            'Retrieving resource…',
            'Checking production deployments…',
            '  Disconnects 1 project and removes its environment variables:',
            '    fluid-chat (production, preview, development)',
            '      KV_REST_API_URL, KV_URL, REDIS_URL',
            ...staleFluidChat,
            '?',
          ].join('\n')
        );
        expectProjectsListedOnce(['fluid-chat']);
        expect(mutations).toEqual([]);
        client.stdin.write('n\n');

        await expect(client.stderr).toOutput('> Canceled');
        await expect(exitCodePromise).resolves.toEqual(0);
        expect(lookups).toEqual(['prj_fluidchat']);
        expect(mutations).toEqual([]);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).not.toContain('Disconnected');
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

        const exitCodePromise = deleteWithDisconnectAll();
        await expect(client.stderr).toOutput('? Are you sure? (y/N)');

        const beforePrompt = stripAnsi(client.stderr.getFullOutput()).split(
          '? Are you sure?'
        )[0];
        expect(beforePrompt).toEqual(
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

      it('stops before the lookups without --yes when it cannot prompt', async () => {
        const { lookups, mutations } = useConnectedResource(resource, [
          fluidChat,
        ]);
        client.stdin.isTTY = false;

        await expect(deleteWithDisconnectAll()).resolves.toEqual(1);

        expect(client.stderr.getFullOutput()).toEqual(
          'Retrieving resource…\nError: Confirmation required. Use `--yes` to skip the confirmation prompt.\n'
        );
        expect(lookups).toEqual([]);
        expect(mutations).toEqual([]);
      });

      it('suggests a command that the parser accepts', async () => {
        useConnectedResource(resource, [
          fluidChat,
          { ...api, production: 500 },
        ]);

        await expect(
          deleteWithDisconnectAll(...approve, '--json')
        ).resolves.toEqual(0);

        const next = JSON.parse(client.stdout.getFullOutput()).next;
        expect(next).toHaveLength(1);
        const [list] = next;
        const parsedList = parseArguments(
          list.argv.slice(1),
          getFlagsSpecification(listCommand.options)
        );
        expect(parsedList.args).toEqual(['list', '<PROJECT_ID>']);
        expect(parsedList.flags['--environment']).toEqual('production');
      });

      describe('after the disconnect is done', () => {
        it('prints the receipt when the delete prompt is declined', async () => {
          const { mutations } = useConnectedResource(resource, [fluidChat]);

          const exitCodePromise = deleteWithDisconnectAll();
          await expect(client.stderr).toOutput('? Are you sure? (y/N)');
          client.stdin.write('y\n');
          await expect(client.stderr).toOutput(
            '> fluid-chat-redis will be deleted permanently.'
          );
          await expect(client.stderr).toOutput('? Are you sure? (y/N)');
          client.stdin.write('n\n');

          await expect(exitCodePromise).resolves.toEqual(0);
          expect(mutations).toEqual(['disconnect']);
          const stderr = client.stderr.getFullOutput();
          expect(stderr).not.toContain('successfully deleted');
          expect(stderr).toContain(
            ['> Canceled', ...receiptFluidChat].join('\n')
          );
        });

        it('prints the receipt when Ctrl+C stops the delete prompt', async () => {
          const { mutations } = useConnectedResource(resource, [fluidChat]);
          // The prompt library rejects with this message on Ctrl+C.
          vi.spyOn(client.input, 'confirm')
            .mockResolvedValueOnce(true)
            .mockRejectedValueOnce(
              new Error('User force closed the prompt with 0 null')
            );

          await expect(deleteWithDisconnectAll()).rejects.toThrow(
            'User force closed the prompt'
          );

          expect(mutations).toEqual(['disconnect']);
          const stderr = client.stderr.getFullOutput();
          expect(stderr).not.toContain('successfully deleted');
          expect(stderr).toContain(
            [
              '> Success! Disconnected all projects from fluid-chat-redis',
              '> fluid-chat-redis will be deleted permanently.',
              ...receiptFluidChat,
            ].join('\n')
          );
        });

        it('prints the receipt when the delete request fails', async () => {
          failDeleteRequest();
          const { mutations } = useConnectedResource(resource, [fluidChat]);

          await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(1);

          expect(mutations).toEqual(['disconnect']);
          const stderr = client.stderr.getFullOutput();
          expect(stderr).not.toContain('successfully deleted');
          expect(stderr).toContain(
            [
              'Error: A problem occurred when attempting to delete fluid-chat-redis: Response Error (500)',
              ...receiptFluidChat,
            ].join('\n')
          );
          expect(client.stdout.getFullOutput()).toEqual('');
        });

        it('prints the receipt on stderr when the delete request fails with --json', async () => {
          failDeleteRequest();
          const { mutations } = useConnectedResource(resource, [
            fluidChat,
            { ...api, production: 500 },
          ]);

          await expect(
            deleteWithDisconnectAll(...approve, '--json')
          ).resolves.toEqual(1);

          expect(mutations).toEqual(['disconnect']);
          expect(client.stdout.getFullOutput()).toEqual('');
          expect(client.stderr.getFullOutput()).toEqual(
            [
              'Retrieving resource…',
              'Disconnecting projects from resource…',
              'Deleting resource…',
              'Error: A problem occurred when attempting to delete fluid-chat-redis: Response Error (500)',
              '  Disconnected    fluid-chat, api',
              '  Removed         KV_REST_API_URL, KV_URL, REDIS_URL',
              '',
              '! 1 project was not checked for a production deployment: api.',
              '  If it has a production deployment, that deployment still has the old environment variable values.',
              '  Project ID      prj_api (api)',
              ...listProductionDeployments,
              '',
            ].join('\n')
          );
        });

        describe('when the receipt cannot print', () => {
          function failReceipt() {
            const print = output.print;
            vi.spyOn(output, 'print').mockImplementation((text: string) => {
              if (text.includes('Disconnected    ')) {
                throw new Error('receipt failed');
              }
              print(text);
            });
            const debug = vi.spyOn(output, 'debug');
            return () =>
              debug.mock.calls.filter(([message]) =>
                String(message).includes('disconnect receipt')
              );
          }

          it('keeps exit code 0 of a completed delete', async () => {
            const { mutations } = useConnectedResource(resource, [fluidChat]);
            const receiptFaults = failReceipt();

            await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(
              0
            );

            expect(mutations).toEqual(['disconnect', 'delete']);
            expect(client.stderr.getFullOutput()).toContain(
              '> Success! fluid-chat-redis successfully deleted.'
            );
            expect(receiptFaults()).toEqual([
              ['Could not print the disconnect receipt: receipt failed'],
            ]);
          });

          it('keeps exit code 1 of a failed delete', async () => {
            failDeleteRequest();
            useConnectedResource(resource, [fluidChat]);
            const receiptFaults = failReceipt();

            await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(
              1
            );

            expect(client.stderr.getFullOutput()).toContain(
              'Error: A problem occurred when attempting to delete fluid-chat-redis: Response Error (500)'
            );
            expect(receiptFaults()).toHaveLength(1);
          });
        });
      });

      describe('lookup bounds', () => {
        it('gives each lookup the shared deadline, no retry, and the bail on a rate limit', async () => {
          useConnectedResource(resource, numberedProjects(3));
          // The mock client adds `retry` to the options that it receives, so
          // copy the options before it does.
          const lookupOptions: FetchOptions[] = [];
          const fetch = client.fetch.bind(client);
          vi.spyOn(client, 'fetch').mockImplementation(
            (url: string, options: FetchOptions = {}) => {
              if (url.startsWith('/v9/projects/')) {
                lookupOptions.push({ ...options });
              }
              return fetch(url, options);
            }
          );

          await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

          expect(lookupOptions).toHaveLength(3);
          for (const options of lookupOptions) {
            expect(options.retry).toEqual({ retries: 0 });
            expect(options.bailOn429).toEqual(true);
            expect(options.signal).toBeInstanceOf(AbortSignal);
            expect(options.signal).toBe(lookupOptions[0].signal);
          }
        });

        it('stops all lookups at one deadline of 10 seconds and then deletes', async () => {
          const { mutations } = useConnectedResource(
            resource,
            numberedProjects(12)
          );
          const deadline = new AbortController();
          const timeout = vi
            .spyOn(AbortSignal, 'timeout')
            .mockReturnValue(deadline.signal);
          const lookups = holdProjectLookups();

          const exitCodePromise = deleteWithDisconnectAll(...approve);
          await lookups.started(1);
          expect(timeout.mock.calls).toEqual([[10_000]]);
          expect(lookups.held).toHaveLength(5);
          for (const lookup of lookups.held) {
            expect(lookup.signal).toBe(deadline.signal);
          }
          expect(mutations).toEqual([]);
          const timedOut = new Error('The operation timed out');
          timedOut.name = 'TimeoutError';
          deadline.abort(timedOut);

          await expect(exitCodePromise).resolves.toEqual(0);
          // The 7 lookups that waited saw the deadline and made no request.
          expect(lookups.held.map(lookup => lookup.endedAtStart)).toEqual([
            ...Array(5).fill(false),
            ...Array(7).fill(true),
          ]);
          expect(mutations).toEqual(['disconnect', 'delete']);
          const stderr = client.stderr.getFullOutput();
          expect(stderr).toContain(
            "  Couldn't check 12 projects for a production deployment: project-1, project-2, project-3, project-4, project-5, project-6, project-7, project-8, project-9, project-10, project-11, project-12.\n"
          );
          expect(stderr).not.toContain('Error');
        });

        it('runs at most 5 lookups at the same time', async () => {
          useConnectedResource(resource, numberedProjects(12));
          const lookups = holdProjectLookups();

          const exitCodePromise = deleteWithDisconnectAll(...approve);
          // The first lookups start in one synchronous step.
          await lookups.started(1);
          expect(lookups.held).toHaveLength(5);
          // Each lookup that ends lets one more start, until all 12 ran.
          for (let ended = 0; ended < 12; ended += 1) {
            lookups.held[ended].respond();
            await lookups.started(Math.min(ended + 6, 12));
          }

          await expect(exitCodePromise).resolves.toEqual(0);
          expect(lookups.held).toHaveLength(12);
          expect(lookups.mostInFlight()).toEqual(5);
        });
      });

      it('gives no advice to deploy again after a delete', async () => {
        useConnectedResource(resource, [fluidChat]);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain([...staleFluidChat, ''].join('\n'));
        expect(stderr).not.toMatch(/redeploy/i);
        expect(client.stdout.getFullOutput()).toEqual('');
      });

      it('gives no advice to deploy again after a delete with --json', async () => {
        useConnectedResource(resource, [fluidChat]);

        await expect(
          deleteWithDisconnectAll(...approve, '--json')
        ).resolves.toEqual(0);

        const stdout = client.stdout.getFullOutput();
        const result = JSON.parse(stdout);
        expect(result.warnings).toEqual([
          {
            reason: 'production_deployment_affected',
            message:
              '1 project has a production deployment that uses fluid-chat-redis: fluid-chat. After the delete, that deployment still has the old environment variable values. They point at a resource that no longer exists.',
          },
        ]);
        // No project is unchecked, so no step is left.
        expect(result).not.toHaveProperty('next');
        expect(stdout).not.toMatch(/redeploy/i);
        expect(client.stderr.getFullOutput()).not.toMatch(/redeploy/i);
      });

      it('gives a different warning for a disconnect and for a delete of the same resource', async () => {
        useConnectedResource(resource, [fluidChat]);

        client.setArgv(
          'integration',
          'resource',
          'disconnect',
          resource.name,
          '--all',
          ...approve,
          '--json'
        );
        await expect(integrationCommand(client)).resolves.toEqual(0);
        const disconnectOutput = client.stdout.getFullOutput();
        await expect(
          deleteWithDisconnectAll(...approve, '--json')
        ).resolves.toEqual(0);
        const deleteOutput = client.stdout
          .getFullOutput()
          .slice(disconnectOutput.length);

        const [disconnectWarning] = JSON.parse(disconnectOutput).warnings;
        const [deleteWarning] = JSON.parse(deleteOutput).warnings;
        expect(disconnectWarning).toEqual({
          reason: 'production_deployment_affected',
          message:
            '1 project has a production deployment: fluid-chat. That deployment keeps the old environment variable values and keeps working. The next deployment of the project will not have these variables.',
        });
        expect(deleteWarning).toEqual({
          reason: 'production_deployment_affected',
          message:
            '1 project has a production deployment that uses fluid-chat-redis: fluid-chat. After the delete, that deployment still has the old environment variable values. They point at a resource that no longer exists.',
        });
      });

      it('does not put a resource name that is not safe in the warning', async () => {
        useConnectedResource(
          { id: 'store_redis', name: 'my redis; rm -rf ~' },
          [fluidChat]
        );

        client.setArgv(
          'integration',
          'resource',
          'delete',
          'store_redis',
          '--disconnect-all',
          '--confirm-name',
          'store_redis'
        );
        await expect(integrationCommand(client)).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toContain(
          '! 1 project has a production deployment that uses this resource: fluid-chat.\n'
        );
      });

      it.each([
        '--json',
        '--format=json',
      ])('returns the projects and the warnings with %s', async format => {
        const { lookups, mutations } = useConnectedResource(resource, [
          fluidChat,
          {
            projectId: 'prj_docs',
            name: 'docs',
            environments: ['preview'],
            environmentVariables: null,
            production: { id: 'dpl_docs', url: 'docs-acme.vercel.app' },
          },
          api,
          {
            projectId: 'prj_jobs',
            name: 'jobs',
            environmentVariables: ['REDIS_URL'],
            production: 500,
          },
        ]);

        await expect(
          deleteWithDisconnectAll(...approve, format)
        ).resolves.toEqual(0);

        expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
          resource: 'fluid-chat-redis',
          removed: true,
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
              id: 'prj_docs',
              name: 'docs',
              environments: ['preview'],
              environmentVariables: null,
              hasProductionDeployment: null,
              productionDeploymentCheck: 'not_needed',
            },
            {
              id: 'prj_api',
              name: 'api',
              environments: ['production', 'preview', 'development'],
              environmentVariables: ['REDIS_URL'],
              hasProductionDeployment: false,
              productionDeploymentCheck: 'checked',
            },
            {
              id: 'prj_jobs',
              name: 'jobs',
              environments: ['production', 'preview', 'development'],
              environmentVariables: ['REDIS_URL'],
              hasProductionDeployment: null,
              productionDeploymentCheck: 'not_checked',
            },
          ],
          warnings: [
            {
              reason: 'production_deployment_affected',
              message:
                '1 project has a production deployment that uses fluid-chat-redis: fluid-chat. After the delete, that deployment still has the old environment variable values. They point at a resource that no longer exists.',
            },
            {
              reason: 'incomplete_results',
              message:
                '1 project was not checked for a production deployment: jobs. If it has a production deployment, that deployment still has the old environment variable values.',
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
              when: listWhen,
            },
          ],
        });
        // The progress lines are not new. The preview, the warning, and the
        // receipt must stay out of a JSON run that gives a result.
        expect(client.stderr.getFullOutput()).toEqual(
          'Retrieving resource…\nDisconnecting projects from resource…\nDeleting resource…\n'
        );
        expect(lookups.sort()).toEqual([
          'prj_api',
          'prj_fluidchat',
          'prj_jobs',
        ]);
        expect(mutations).toEqual(['disconnect', 'delete']);
      });

      it('leaves out `warnings` and `next` when no production deployment has the variables', async () => {
        useConnectedResource(resource, [{ ...fluidChat, production: null }]);

        await expect(
          deleteWithDisconnectAll(...approve, '--json')
        ).resolves.toEqual(0);

        expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
          resource: 'fluid-chat-redis',
          removed: true,
          disconnectedProjects: [
            {
              id: 'prj_fluidchat',
              name: 'fluid-chat',
              environments: ['production', 'preview', 'development'],
              environmentVariables: ['KV_REST_API_URL', 'KV_URL', 'REDIS_URL'],
              hasProductionDeployment: false,
              productionDeploymentCheck: 'checked',
            },
          ],
        });
      });

      it('changes nothing for a resource with no connected projects', async () => {
        const { lookups, mutations } = useConnectedResource(resource, []);

        await expect(deleteWithDisconnectAll(...approve)).resolves.toEqual(0);

        expect(client.stderr.getFullOutput()).toEqual(
          [
            'Retrieving resource…',
            '> fluid-chat-redis has no projects to disconnect.',
            'Deleting resource…',
            '> Success! fluid-chat-redis successfully deleted.',
            '',
          ].join('\n')
        );
        expect(client.stdout.getFullOutput()).toEqual('');
        expect(lookups).toEqual([]);
        expect(mutations).toEqual(['delete']);
      });

      it('keeps the JSON result of a resource with no connected projects', async () => {
        const { lookups } = useConnectedResource(resource, []);

        await expect(
          deleteWithDisconnectAll(...approve, '--json')
        ).resolves.toEqual(0);

        expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
          resource: 'fluid-chat-redis',
          removed: true,
        });
        expect(lookups).toEqual([]);
      });

      it('still refuses a connected resource without --disconnect-all', async () => {
        const { lookups, mutations } = useConnectedResource(resource, [
          fluidChat,
        ]);

        client.setArgv(
          'integration',
          'resource',
          'delete',
          resource.name,
          '--yes'
        );
        await expect(integrationCommand(client)).resolves.toEqual(1);

        expect(client.stderr.getFullOutput()).toEqual(
          'Retrieving resource…\nError: Cannot delete resource fluid-chat-redis while it has connected projects. Please disconnect any projects using this resource first or use the `--disconnect-all` option.\n'
        );
        expect(lookups).toEqual([]);
        expect(mutations).toEqual([]);
      });
    });

    describe('approval', () => {
      const resource = 'store-acme-no-projects';
      let deleted: string[];

      beforeEach(() => {
        deleted = [];
        const teams = useTeams('team_dummy');
        client.config.currentTeam = Array.isArray(teams)
          ? teams[0].id
          : teams.teams[0].id;
        mockDeleteResource({
          onDelete(resourceId) {
            deleted.push(resourceId);
          },
        });
      });

      const effects = [
        'Deletes resource store-acme-no-projects (Acme) and all its data.',
        'This cannot be undone.',
      ];

      it('needs approval without a terminal, with exit 1 and no JSON as before', async () => {
        useResources();
        client.stdin.isTTY = false;
        client.setArgv('integration-resource', 'delete', resource);

        expect(await integrationResourceCommand(client)).toEqual(1);
        expect(deleted).toEqual([]);
        expect(client.stdout.getFullOutput()).toEqual('');
        expect(client.stderr.getFullOutput()).toContain(
          `integration-resource delete store_4 --confirm-name ${resource}`
        );
      });

      it('keeps --yes working for scripts, with a deprecation warning', async () => {
        useResources();
        client.stdin.isTTY = false;
        client.setArgv('integration-resource', 'delete', resource, '--yes');

        expect(await integrationResourceCommand(client)).toEqual(0);
        expect(deleted).toEqual(['store_4']);
        expect(client.stderr.getFullOutput()).toContain(
          `--yes is deprecated for this command. Use --confirm-name ${resource}.`
        );
      });

      it.each([
        [[]],
        [['--yes']],
      ])('stops an agent passing %j, naming the command to run by the resource ID', async flags => {
        useResources();
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('integration-resource', 'delete', resource, ...flags);

        expect(await integrationResourceCommand(client)).toEqual(2);
        expect(deleted).toEqual([]);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
          data: {
            consequence: 'severe',
            kind: 'delete',
            noun: 'resource',
            target: resource,
            effects,
          },
          next: [
            {
              command: `vercel integration-resource delete store_4 --confirm-name ${resource}`,
            },
          ],
        });
      });

      it('deletes the resource for an agent with --confirm-name', async () => {
        useResources();
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'delete',
          resource,
          '--confirm-name',
          resource
        );

        expect(await integrationResourceCommand(client)).toEqual(0);
        expect(deleted).toEqual(['store_4']);
      });

      it('deletes nothing when --confirm-name names another resource', async () => {
        useResources();
        client.setArgv(
          'integration-resource',
          'delete',
          resource,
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
        client.setArgv('integration-resource', 'delete', 'store-missing');

        expect(await integrationResourceCommand(client)).toEqual(1);
        expect(client.stdout.getFullOutput()).not.toContain(
          'confirmation_required'
        );
      });

      const idAndNameClash: Resource[] = [
        {
          id: 'store_X',
          externalResourceId: 'ext_a',
          type: 'integration',
          name: 'alpha',
          projectsMetadata: [],
        },
        {
          id: 'store_other',
          externalResourceId: 'ext_b',
          type: 'integration',
          name: 'store_X',
          projectsMetadata: [],
        },
      ];

      it('picks the resource with that ID over one with that name', async () => {
        mockResources(idAndNameClash);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('integration-resource', 'delete', 'store_X');

        expect(await integrationResourceCommand(client)).toEqual(2);
        expect(deleted).toEqual([]);
        expect(JSON.parse(client.stdout.getFullOutput()).data.target).toEqual(
          'alpha'
        );
      });

      it('deletes the resource with that ID, not the one with that name', async () => {
        mockResources(idAndNameClash);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'delete',
          'store_X',
          '--confirm-name',
          'alpha'
        );

        expect(await integrationResourceCommand(client)).toEqual(0);
        expect(deleted).toEqual(['store_X']);
      });

      it('still finds a resource by its name', async () => {
        mockResources(idAndNameClash);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'delete',
          'alpha',
          '--confirm-name',
          'alpha'
        );

        expect(await integrationResourceCommand(client)).toEqual(0);
        expect(deleted).toEqual(['store_X']);
      });

      it('asks an agent on a terminal to type the ID when the name is free-form', async () => {
        mockResources([
          {
            id: 'store_hostile',
            externalResourceId: 'ext_hostile',
            type: 'integration',
            name: 'x & calc.exe',
            projectsMetadata: [],
          },
        ]);
        const text = vi
          .spyOn(client.input, 'text')
          .mockResolvedValue('store_hostile');
        client.isAgent = true;
        client.stdin.isTTY = true;
        client.setArgv(
          'integration-resource',
          'delete',
          'x & calc.exe',
          '--non-interactive=false'
        );

        expect(await integrationResourceCommand(client)).toEqual(0);
        expect(text).toHaveBeenCalledWith({
          message: 'To confirm, type the resource ID "store_hostile":',
        });
        expect(deleted).toEqual(['store_hostile']);
      });

      it('asks a person the y/N question they got before', async () => {
        vi.restoreAllMocks();
        useResources();
        const text = vi.spyOn(client.input, 'text');
        const confirm = vi
          .spyOn(client.input, 'confirm')
          .mockResolvedValue(true);
        client.setArgv('integration-resource', 'delete', resource);

        expect(await integrationResourceCommand(client)).toEqual(0);
        expect(text).not.toHaveBeenCalled();
        expect(confirm).toHaveBeenCalledWith(chalk.red('Are you sure?'), false);
        expect(client.stderr.getFullOutput()).toContain(
          `${resource} will be deleted permanently.`
        );
        expect(deleted).toEqual(['store_4']);
      });

      it('needs the team named without a terminal when the user has several', async () => {
        useResources();
        createTeam();
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'delete',
          resource,
          '--confirm-name',
          resource
        );

        expect(await integrationResourceCommand(client)).toEqual(2);
        expect(deleted).toEqual([]);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload).toMatchObject({ reason: 'missing_scope' });
        expect(payload.next[0].command).toBe(
          `vercel integration-resource delete store_4 --confirm-name ${resource} --scope <TEAM>`
        );
      });

      it('deletes for an agent with several teams once --scope names one', async () => {
        useResources();
        createTeam();
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'delete',
          resource,
          '--confirm-name',
          resource,
          '--scope',
          'team_dummy'
        );

        expect(await integrationResourceCommand(client)).toEqual(0);
        expect(deleted).toEqual(['store_4']);
      });

      it('names the resource by its ID when --confirm-name comes first', async () => {
        const name = 'x & calc.exe';
        mockResources([
          {
            id: 'store_hostile',
            externalResourceId: 'ext_hostile',
            type: 'integration',
            name,
            projectsMetadata: [],
          },
        ]);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'integration-resource',
          'delete',
          '--confirm-name',
          name,
          name
        );

        expect(await integrationResourceCommand(client)).toEqual(2);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload.next[0].command).not.toContain('calc.exe');
        expect(payload.next[0].command).toEqual(
          'vercel integration-resource delete store_hostile --confirm-name store_hostile'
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
            projectsMetadata: [],
          },
        ]);
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('integration-resource', 'delete', name);

        expect(await integrationResourceCommand(client)).toEqual(2);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload.data.target).toEqual('store_hostile');
        expect(payload.next[0].command).toEqual(
          'vercel integration-resource delete store_hostile --confirm-name store_hostile'
        );
        expect(payload.next[0].command).not.toContain('calc.exe');
      });

      it('tracks the approval and redacts --confirm-name', async () => {
        useResources();
        client.setArgv(
          'integration-resource',
          'delete',
          resource,
          '--confirm-name',
          resource
        );

        expect(await integrationResourceCommand(client)).toEqual(0);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:delete', value: 'delete' },
          { key: 'argument:resource', value: '[REDACTED]' },
          { key: 'option:confirm-name', value: '[REDACTED]' },
          { key: 'approval', value: 'severe:approved' },
        ]);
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

      it('returns JSON output when deleting a resource with --yes', async () => {
        useResources();
        mockDeleteResource();
        const resource = 'store-acme-no-projects';

        client.setArgv(
          'integration-resource',
          'delete',
          resource,
          '--yes',
          '--format=json'
        );
        const exitCode = await integrationResourceCommand(client);
        expect(exitCode).toEqual(0);

        const jsonOutput = JSON.parse(client.stdout.getFullOutput());
        expect(jsonOutput).toEqual({
          resource,
          removed: true,
          warnings: [
            {
              reason: 'deprecated',
              message: `--yes is deprecated for this command. Use --confirm-name ${resource}.`,
            },
          ],
        });
      });

      it('should error when --format=json is used without an approval', async () => {
        const resource = 'store-acme-no-projects';

        client.setArgv(
          'integration-resource',
          'delete',
          resource,
          '--format=json'
        );
        const exitCode = await integrationResourceCommand(client);
        expect(exitCode).toEqual(2);
        await expect(client.stderr).toOutput(
          'Error: --json requires --confirm-name to skip confirmation prompts'
        );
      });

      it.each([
        ['rm', false],
        ['del', false],
        ['remove', true],
      ])('runs as %s (deprecated: %s)', async (name, deprecated) => {
        useResources();
        mockDeleteResource();

        client.setArgv(
          'integration-resource',
          name,
          'store-acme-no-projects',
          '--yes'
        );
        expect(await integrationResourceCommand(client)).toEqual(0);
        const warning =
          '`vercel integration-resource remove` is deprecated. Use `vercel integration resource delete`.';
        if (deprecated) {
          expect(client.stderr.getFullOutput()).toContain(warning);
        } else {
          expect(client.stderr.getFullOutput()).not.toContain(warning);
        }
      });

      it('should track --format option in telemetry', async () => {
        useResources();
        mockDeleteResource();
        const resource = 'store-acme-no-projects';

        client.setArgv(
          'integration-resource',
          'delete',
          resource,
          '--yes',
          '--format=json'
        );
        const exitCode = await integrationResourceCommand(client);
        expect(exitCode).toEqual(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'subcommand:delete',
            value: 'delete',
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
            key: 'flag:yes',
            value: 'TRUE',
          },
          {
            key: 'approval',
            value: 'severe:yes',
          },
        ]);
      });

      it('should error with an invalid format value', async () => {
        client.setArgv(
          'integration-resource',
          'delete',
          'acme',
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

    describe('errors', () => {
      describe('without team', () => {
        it('should error when there is no team', async () => {
          client.setArgv('integration-resource', 'delete', 'acme');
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

        afterEach(() => {
          vi.restoreAllMocks();
        });

        it('should error when no arguments passed', async () => {
          client.setArgv('integration-resource', 'delete');
          const exitCodePromise = integrationResourceCommand(client);
          await expect(client.stderr).toOutput(
            'You must specify a resource. See `--help` for details.'
          );
          await expect(exitCodePromise).resolves.toEqual(2);
        });

        it('should error when more than one resource is passed', async () => {
          client.setArgv('integration-resource', 'delete', 'a', 'b');
          const exitCodePromise = integrationResourceCommand(client);
          await expect(client.stderr).toOutput(
            'Cannot specify more than one resource at a time.'
          );
          await expect(exitCodePromise).resolves.toEqual(2);
        });

        it('writes structured JSON in non-interactive mode when more than one resource is passed', async () => {
          vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
            throw new Error(`exit:${code ?? 0}`);
          }) as () => never);
          client.nonInteractive = true;
          client.setArgv(
            '--cwd',
            '/tmp/r',
            'integration-resource',
            'delete',
            'a',
            'b',
            '--yes'
          );
          await expect(integrationResourceCommand(client)).rejects.toThrow(
            'exit:2'
          );
          const payload = JSON.parse(client.stdout.getFullOutput().trim());
          expect(payload.status).toBe('error');
          expect(payload.reason).toBe('invalid_arguments');
          expect(payload.next?.[0]?.command).toContain(
            'integration resource delete <resource> --disconnect-all'
          );
          expect(payload.next?.[0]?.command).toContain('--cwd /tmp/r');
        });

        it('should error when attempting to remove a resource with projects', async () => {
          useResources();
          const resource = 'store-acme-connected-project';

          client.setArgv('integration-resource', 'delete', resource);
          const exitCodePromise = integrationResourceCommand(client);

          await expect(client.stderr).toOutput('Retrieving resource…');
          await expect(client.stderr).toOutput(
            `Error: Cannot delete resource ${resource} while it has connected projects. Please disconnect any projects using this resource first or use the \`--disconnect-all\` option.`
          );

          await expect(exitCodePromise).resolves.toEqual(1);
        });
      });
    });
  });
});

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

function mockResources(stores: Resource[]): void {
  client.scenario.get('/:version/storage/stores', (_req, res) => {
    res.json({ stores });
  });
}

function mockDeleteResource(options?: {
  error?: number;
  onDelete?: (resourceId: string) => void;
}): void {
  client.scenario.delete(
    '/v1/storage/stores/integration/:resourceId',
    (req, res) => {
      if (options?.error) {
        res.status(options.error);
        res.end();
        return;
      }

      options?.onDelete?.(req.params.resourceId);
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
    'To confirm, type the resource name'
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

/**
 * Holds each project lookup at `client.fetch`, so that a test decides when a
 * lookup ends and no test waits on a clock. A held lookup ends with the
 * reason of its signal when the signal aborts, as a request does.
 */
function holdProjectLookups() {
  const held: Array<{
    signal: AbortSignal | null | undefined;
    /** The signal was aborted before the lookup made a request. */
    endedAtStart: boolean;
    respond: () => void;
  }> = [];
  let inFlight = 0;
  let mostInFlight = 0;
  let waiting: { count: number; resolve: () => void } | undefined;
  const fetch = client.fetch.bind(client);
  vi.spyOn(client, 'fetch').mockImplementation(
    (url: string, options: FetchOptions = {}) => {
      if (!url.startsWith('/v9/projects/')) {
        return fetch(url, options);
      }
      const { signal } = options;
      return new Promise((resolve, reject) => {
        const endedAtStart = Boolean(signal?.aborted);
        if (endedAtStart) {
          reject(signal?.reason);
        } else {
          inFlight += 1;
          mostInFlight = Math.max(mostInFlight, inFlight);
          signal?.addEventListener(
            'abort',
            () => {
              inFlight -= 1;
              reject(signal.reason);
            },
            { once: true }
          );
        }
        held.push({
          signal,
          endedAtStart,
          respond: () => {
            inFlight -= 1;
            resolve({ id: url, targets: {} });
          },
        });
        if (waiting && held.length >= waiting.count) {
          const { resolve: started } = waiting;
          waiting = undefined;
          started();
        }
      });
    }
  );
  return {
    held,
    mostInFlight: () => mostInFlight,
    /** Resolves when this number of lookups have started. */
    started(count: number): Promise<void> {
      if (held.length >= count) {
        return Promise.resolve();
      }
      return new Promise(resolve => {
        waiting = { count, resolve };
      });
    },
  };
}
