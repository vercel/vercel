import { describe, it, expect, vi } from 'vitest';
import alias from '../../../../src/commands/alias';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useDeployment } from '../../../mocks/deployment';

vi.setConfig({ testTimeout: 600000 });

describe('alias set', () => {
  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'alias';
      const subcommand = 'set';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = alias(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  describe('missing args', () => {
    it.todo('errors');
  });

  describe('too many args', () => {
    it('names the deployment argument in the usage', async () => {
      useUser();
      client.setArgv('alias', 'set', 'a.vercel.app', 'b.com', 'c.com');

      await expect(alias(client)).resolves.toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        '`vercel alias <deployment> <target>` accepts at most two arguments'
      );
    });
  });

  describe('[custom domain]', () => {
    it('tracks argument', async () => {
      const user = useUser();
      const deployment = {
        uid: 'an id',
        state: 'READY',
        creator: { uid: user.id },
        created: Date.now(),
      };
      client.scenario.post(
        '/:version/deployments/:id/aliases',
        (request, response) => {
          response.json({});
        }
      );
      client.scenario.get('/:version/now/deployments', (request, response) => {
        response.json({ deployments: [deployment] });
      });
      client.scenario.get('/:version/deployments/:id', (request, response) => {
        response.json({ deployment });
      });
      client.setArgv('alias', 'set', 'custom');
      const exitCode = await alias(client);
      expect(exitCode, 'exit code of "alias"').toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: `subcommand:set`,
          value: 'set',
        },
        {
          key: `argument:custom-domain`,
          value: '[REDACTED]',
        },
      ]);
    });
  });

  describe('[ID or URL] [custom domain]', () => {
    it('tracks arguments', async () => {
      const user = useUser();
      const { url } = useDeployment({ creator: user });
      let idOrUrl: string | undefined;
      let aliasTarget: string | undefined;
      client.scenario.post(
        '/:version/deployments/:id/aliases',
        (request, response) => {
          idOrUrl = request.params.id;
          aliasTarget = request.body.alias;
          response.json({});
        }
      );
      client.setArgv('alias', 'set', url, 'custom');
      const exitCode = await alias(client);
      expect(exitCode, 'exit code of "alias"').toEqual(0);
      expect(idOrUrl).toEqual(url);
      expect(aliasTarget).toEqual('custom');

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: `subcommand:set`,
          value: 'set',
        },
        {
          key: `argument:id-or-url`,
          value: '[REDACTED]',
        },
        {
          key: `argument:custom-domain`,
          value: '[REDACTED]',
        },
      ]);
    });

    it('passes valid URLs as hosts to the alias endpoint', async () => {
      useUser();
      const url = 'https://my-alias.vercel.app';
      let idOrUrl: string | undefined;
      client.scenario.post(
        '/:version/deployments/:id/aliases',
        (request, response) => {
          idOrUrl = request.params.id;
          response.json({});
        }
      );

      client.setArgv('alias', 'set', url, 'custom');
      const exitCode = await alias(client);

      expect(exitCode, 'exit code of "alias"').toEqual(0);
      expect(idOrUrl).toEqual('my-alias.vercel.app');
    });

    it('passes IDs unchanged to the alias endpoint', async () => {
      useUser();
      const id = 'abc123';
      let idOrUrl: string | undefined;
      client.scenario.post(
        '/:version/deployments/:id/aliases',
        (request, response) => {
          idOrUrl = request.params.id;
          response.json({});
        }
      );

      client.setArgv('alias', 'set', id, 'custom');
      const exitCode = await alias(client);

      expect(exitCode, 'exit code of "alias"').toEqual(0);
      expect(idOrUrl).toEqual(id);
    });

    it.each([
      { name: 'an alias host', source: 'first-alias.vercel.app' },
      { name: 'an alias URL', source: 'https://first-alias.vercel.app' },
    ])('assigns a hostname when the source is $name', async ({ source }) => {
      useUser();
      const sourceHost = 'first-alias.vercel.app';
      const target = 'second-alias.vercel.app';
      const requests: string[] = [];
      // The alias endpoint resolves an alias source to its deployment. The
      // CLI loads the same deployment for the deployment-only alias warning.
      client.scenario.get('/v13/deployments/:id', (request, response) => {
        requests.push(`lookup ${request.params.id}`);
        response.json({
          id: 'dpl_alias_source',
          url: 'alias-source-abc123.vercel.app',
          projectId: 'prj_alias_source',
          target: null,
        });
      });
      client.scenario.post(
        '/:version/deployments/:id/aliases',
        (request, response) => {
          requests.push(`alias ${request.params.id} ${request.body.alias}`);
          response.json({ uid: 'alias_1', alias: request.body.alias });
        }
      );

      client.setArgv('alias', 'set', source, target);
      const exitCode = await alias(client);

      expect(exitCode, 'exit code of "alias"').toEqual(0);
      expect(requests.sort()).toEqual([
        `alias ${sourceHost} ${target}`,
        `lookup ${sourceHost}`,
      ]);
      await expect(client.stderr).toOutput(
        `https://${target} now points to ${source}`
      );
    });

    it.each([
      {
        name: 'a malformed URL',
        idOrUrl: 'https://%',
        expectedIdOrUrl: 'https://%',
      },
      {
        name: 'an unknown ID',
        idOrUrl: 'unknown-source-id',
        expectedIdOrUrl: 'unknown-source-id',
      },
      {
        name: 'an unknown URL',
        idOrUrl: 'https://missing-alias.vercel.app',
        expectedIdOrUrl: 'missing-alias.vercel.app',
      },
    ])('fails when the source is $name that the API does not find', async ({
      idOrUrl,
      expectedIdOrUrl,
    }) => {
      useUser();
      const target = 'unknown-source-target.vercel.app';
      const notFound = { error: { code: 'not_found', message: 'Not found' } };
      const requests: string[] = [];
      // A hostname target also starts the deployment lookup for the
      // deployment-only alias warning. That lookup fails for these sources.
      client.scenario.get('/v13/deployments/:id', (request, response) => {
        requests.push(`lookup ${request.params.id}`);
        response.status(404).json(notFound);
      });
      client.scenario.post(
        '/:version/deployments/:id/aliases',
        (request, response) => {
          requests.push(`alias ${request.params.id} ${request.body.alias}`);
          response.status(404).json(notFound);
        }
      );

      client.setArgv('alias', 'set', idOrUrl, target);
      const exitCode = await alias(client);

      expect(exitCode, 'exit code of "alias"').toEqual(1);
      expect(requests.sort()).toEqual([
        `alias ${expectedIdOrUrl} ${target}`,
        `lookup ${expectedIdOrUrl}`,
      ]);
      await expect(client.stderr).toOutput(
        `Failed to find ID or URL ${expectedIdOrUrl}`
      );
    });
  });

  describe('[production deployment] [hostname]', () => {
    const host = 'bun-dockerfile.vercel.app';

    function setup({
      target = 'production',
      isProjectDomain = false,
      deploymentType = 'all_except_custom_domains',
      aliasFails = false,
    }: {
      target?: 'production' | 'staging';
      isProjectDomain?: boolean;
      deploymentType?: string | null;
      aliasFails?: boolean;
    } = {}) {
      const project = {
        id: 'prj_alias123',
        name: 'tiny-bun',
        ssoProtection: deploymentType ? { deploymentType } : null,
      };
      const user = useUser();
      const { url } = useDeployment({ creator: user, project, target });
      const calls: string[] = [];

      client.scenario.get(
        `/v9/projects/${project.id}/domains/:domain`,
        (request, response) => {
          calls.push('project-domain');
          if (isProjectDomain) {
            response.json({
              name: request.params.domain,
              projectId: project.id,
            });
            return;
          }
          response.status(404).json({
            error: { code: 'not_found', message: 'Domain not found' },
          });
        }
      );
      client.scenario.get(`/v9/projects/${project.id}`, (_req, response) => {
        response.json(project);
      });
      client.scenario.post('/projects/:idOrName/alias', (_req, response) => {
        calls.push('add-project-domain');
        response.json([]);
      });
      client.scenario.post(
        '/:version/deployments/:id/aliases',
        (request, response) => {
          calls.push('deployment-alias');
          if (aliasFails) {
            response.status(404).json({
              error: { code: 'not_found', message: 'Not found' },
            });
            return;
          }
          response.json({ uid: 'alias_1', alias: request.body.alias });
        }
      );

      return { url, calls };
    }

    it('warns that the alias is on this deployment only and how to make it a production domain', async () => {
      const { url, calls } = setup();
      client.setArgv('alias', 'set', url, host, '--scope', 'rauchg');

      await expect(alias(client)).resolves.toEqual(0);

      expect(calls).toContain('deployment-alias');
      expect(calls).not.toContain('add-project-domain');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "bun-dockerfile.vercel.app is assigned to this deployment only, so it won't follow future production deployments."
      );
      expect(stderr).toContain(
        "Deployment Protection (Vercel Authentication) covers it, so it isn't public."
      );
      expect(stderr).toContain(
        'To make it public and follow production, add it to project tiny-bun:'
      );
      expect(stderr).toContain(
        'vercel domains add bun-dockerfile.vercel.app tiny-bun --scope rauchg'
      );
    });

    it('does not promise a public URL when protection covers production domains', async () => {
      const { url } = setup({ deploymentType: 'all' });
      client.setArgv('alias', 'set', url, host);

      await expect(alias(client)).resolves.toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Deployment Protection (Vercel Authentication) covers it, so it isn't public."
      );
      expect(stderr).toContain(
        'To make it follow production, add it to project tiny-bun:'
      );
      expect(stderr).not.toContain('public and follow production');
    });

    it('leaves out protection when the project has none', async () => {
      const { url } = setup({ deploymentType: null });
      client.setArgv('alias', 'set', url, host);

      await expect(alias(client)).resolves.toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('is assigned to this deployment only');
      expect(stderr).not.toContain('Deployment Protection');
      expect(stderr).toContain(
        'To make it follow production, add it to project tiny-bun:'
      );
    });

    it('leaves out protection for custom domains', async () => {
      const { url } = setup();
      client.scenario.get('/v5/domains/:domain', (request, response) => {
        response.json({
          domain: {
            name: request.params.domain,
            serviceType: 'external',
            verified: true,
          },
        });
      });
      client.setArgv('alias', 'set', url, 'bun.example.com');

      await expect(alias(client)).resolves.toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "bun.example.com is assigned to this deployment only, so it won't follow future production deployments."
      );
      expect(stderr).not.toContain('Deployment Protection');
      expect(stderr).toContain(
        'To make it follow production, add it to project tiny-bun:'
      );
      expect(stderr).toContain('vercel domains add bun.example.com tiny-bun');
    });

    it('does not warn when the hostname is already a project domain', async () => {
      const { url, calls } = setup({ isProjectDomain: true });
      client.setArgv('alias', 'set', url, host);

      await expect(alias(client)).resolves.toEqual(0);

      expect(calls).toEqual(['deployment-alias', 'project-domain']);
      expect(client.stderr.getFullOutput()).not.toContain(
        'assigned to this deployment only'
      );
    });

    it('does not warn for preview deployments', async () => {
      const { url, calls } = setup({ target: 'staging' });
      client.setArgv('alias', 'set', url, host);

      await expect(alias(client)).resolves.toEqual(0);

      expect(calls).toEqual(['deployment-alias']);
      expect(client.stderr.getFullOutput()).not.toContain(
        'assigned to this deployment only'
      );
    });

    it('does not warn when assigning the alias fails', async () => {
      const { url, calls } = setup({ aliasFails: true });
      client.setArgv('alias', 'set', url, host);

      await expect(alias(client)).resolves.toEqual(1);

      expect(calls).toEqual(['deployment-alias']);
      expect(client.stderr.getFullOutput()).not.toContain(
        'assigned to this deployment only'
      );
    });
  });
});
