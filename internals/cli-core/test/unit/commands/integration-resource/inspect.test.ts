import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import integrationResourceCommand from '../../../../src/commands/integration-resource';
import { client } from '../../../mocks/client';
import { type Team, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import type { Resource } from '../../../../src/util/integration-resource/types';

// Listed via the stores endpoint (DB-cached). Its `status` is intentionally
// stale so tests can prove the live per-store fetch overrides it.
const LISTED_RESOURCE: Resource = {
  id: 'store_acme',
  type: 'integration',
  name: 'my-acme',
  status: 'initializing',
  ownership: 'owned',
  product: {
    name: 'Acme',
    slug: 'acme',
    integrationConfigurationId: 'icfg_acme',
  },
  projectsMetadata: [
    {
      id: 'spc_1',
      projectId: 'prj_1',
      name: 'web-app',
      environments: ['production', 'preview'],
    },
  ],
  externalResourceId: 'ext_acme',
};

// Fresh from the partner via the per-store endpoint: status has advanced.
const LIVE_RESOURCE: Resource = {
  ...LISTED_RESOURCE,
  status: 'available',
};

function mockStores(stores: Resource[]) {
  client.scenario.get('/:version/storage/stores', (_req, res) => {
    res.json({ stores });
  });
}

/** Mocks the per-store endpoint (`GET /v1/storage/stores/:id`) live fetch. */
function mockResource(store: Resource) {
  client.scenario.get('/:version/storage/stores/:rid', (_req, res) => {
    res.json({ store });
  });
}

function mockResourceError(status = 500) {
  client.scenario.get('/:version/storage/stores/:rid', (_req, res) => {
    res.status(status).end();
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('integration-resource inspect', () => {
  let team: Team;

  beforeEach(() => {
    useUser();
    const teams = useTeams('team_dummy');
    team = Array.isArray(teams) ? teams[0] : teams.teams[0];
    client.config.currentTeam = team.id;
  });

  it('resolves a resource by name and shows the live status, not the stale list status', async () => {
    mockStores([LISTED_RESOURCE]);
    mockResource(LIVE_RESOURCE);

    client.setArgv('integration-resource', 'inspect', 'my-acme');
    const exitCode = await integrationResourceCommand(client);
    expect(exitCode).toEqual(0);

    const out = client.stderr.getFullOutput();
    // Live status from the per-store endpoint wins over the list's stale value.
    expect(out).toContain('Available');
    expect(out).not.toContain('Initializing');
    expect(out).toContain('Acme');
    expect(out).toContain('web-app');
    // Dashboard row shows the full URL, not just the resource name.
    expect(out).toContain(
      `https://vercel.com/${team.slug}/~/stores/integration/store_acme`
    );
  });

  it('works via the `status` alias', async () => {
    mockStores([LISTED_RESOURCE]);
    mockResource(LIVE_RESOURCE);

    client.setArgv('integration-resource', 'status', 'my-acme');
    const exitCode = await integrationResourceCommand(client);
    expect(exitCode).toEqual(0);
    expect(client.stderr.getFullOutput()).toContain('Available');
  });

  it('tracks subcommand telemetry', async () => {
    mockStores([LISTED_RESOURCE]);
    mockResource(LIVE_RESOURCE);

    client.setArgv('integration-resource', 'inspect', 'my-acme');
    const exitCode = await integrationResourceCommand(client);
    expect(exitCode).toEqual(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:inspect',
        value: 'inspect',
      },
      {
        key: 'argument:resource',
        value: '[REDACTED]',
      },
    ]);
  });

  it('outputs the resource shape as JSON with the live status', async () => {
    mockStores([LISTED_RESOURCE]);
    mockResource(LIVE_RESOURCE);

    client.setArgv(
      'integration-resource',
      'inspect',
      'my-acme',
      '--format=json'
    );
    const exitCode = await integrationResourceCommand(client);
    expect(exitCode).toEqual(0);

    const json = JSON.parse(client.stdout.getFullOutput());
    expect(json).toEqual({
      resource: {
        id: 'store_acme',
        name: 'my-acme',
        status: 'available',
        ownership: 'owned',
        product: 'Acme',
        integration: 'acme',
        installationId: 'icfg_acme',
        projects: [
          {
            id: 'prj_1',
            name: 'web-app',
            environments: ['production', 'preview'],
          },
        ],
        billingPlan: null,
        credentialTypes: null,
        credentialTypesTransition: null,
        secretRotation: null,
        createdAt: null,
        updatedAt: null,
        dashboard: `https://vercel.com/${team.slug}/~/stores/integration/store_acme`,
      },
    });
  });

  it('marks sandbox resources with a claim hint', async () => {
    const sandboxListed: Resource = {
      ...LISTED_RESOURCE,
      id: 'store_stripe',
      name: 'my-stripe',
      ownership: 'sandbox',
    };
    mockStores([sandboxListed]);
    mockResource({ ...sandboxListed, status: 'available' });

    client.setArgv('integration-resource', 'inspect', 'my-stripe');
    const exitCode = await integrationResourceCommand(client);
    expect(exitCode).toEqual(0);

    const out = client.stderr.getFullOutput();
    expect(out).toContain('[SANDBOX]');
    expect(out).toContain('resource claim my-stripe');
  });

  it('errors when the resource is not found', async () => {
    mockStores([LISTED_RESOURCE]);

    client.setArgv('integration-resource', 'inspect', 'does-not-exist');
    const exitCode = await integrationResourceCommand(client);
    expect(exitCode).toEqual(1);
    expect(client.stderr.getFullOutput()).toContain(
      'No resource does-not-exist found'
    );
  });

  it('errors when the live per-store fetch fails', async () => {
    mockStores([LISTED_RESOURCE]);
    mockResourceError(500);

    client.setArgv('integration-resource', 'inspect', 'my-acme');
    const exitCode = await integrationResourceCommand(client);
    expect(exitCode).toEqual(1);
    expect(client.stderr.getFullOutput()).toContain(
      'Failed to fetch live status for my-acme'
    );
  });

  it('errors when no resource is specified', async () => {
    client.setArgv('integration-resource', 'inspect');
    const exitCode = await integrationResourceCommand(client);
    expect(exitCode).toEqual(2);
    expect(client.stderr.getFullOutput()).toContain(
      'You must specify a resource'
    );
  });

  describe('created and updated dates', () => {
    const HOUR = 60 * 60 * 1000;
    const NOW = Date.UTC(2026, 9, 28, 21, 3, 22);
    const CREATED_AT = NOW - 30 * 24 * HOUR;
    const UPDATED_AT = NOW - 2 * HOUR;
    const CREATED = '28 September 2026 14:03:22 [30d ago]';
    const UPDATED = '28 October 2026 12:03:22 [2h ago]';

    beforeEach(() => {
      vi.stubEnv('TZ', 'America/Los_Angeles');
      vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    /** The label and the value of each row in the detail block, in order. */
    async function inspectRows(): Promise<Array<[string, string]>> {
      client.setArgv('integration-resource', 'inspect', 'my-acme');
      const exitCode = await integrationResourceCommand(client);
      expect(exitCode).toEqual(0);

      const lines = stripVTControlCharacters(
        client.stderr.getFullOutput()
      ).split('\n');
      const first = lines.findIndex(line => /^\s+Status\b/.test(line));
      return lines.slice(first, lines.indexOf('', first)).map(line => {
        const [, label, value] = /^\s+(.+?)\s{2,}(.*)$/.exec(line) ?? [];
        return [label, value];
      });
    }

    async function inspectJson() {
      client.setArgv('integration-resource', 'inspect', 'my-acme', '--json');
      const exitCode = await integrationResourceCommand(client);
      expect(exitCode).toEqual(0);
      return JSON.parse(client.stdout.getFullOutput());
    }

    it('shows the Created and Updated rows after the Resource ID row', async () => {
      // The list has an old `updatedAt`. The live value must replace it.
      mockStores([
        { ...LISTED_RESOURCE, createdAt: CREATED_AT, updatedAt: CREATED_AT },
      ]);
      mockResource({
        ...LIVE_RESOURCE,
        createdAt: CREATED_AT,
        updatedAt: UPDATED_AT,
      });

      const rows = await inspectRows();

      expect(rows.map(([label]) => label)).toEqual([
        'Status',
        'Ownership',
        'Product',
        'Integration',
        'Resource ID',
        'Created',
        'Updated',
        'Dashboard',
      ]);
      expect(Object.fromEntries(rows)).toMatchObject({
        Created: CREATED,
        Updated: UPDATED,
      });
    });

    it.each([
      ['null', { updatedAt: null }],
      ['absent', {}],
    ])('omits the Updated row when `updatedAt` is %s', async (_case, dates) => {
      const resource: Resource = {
        ...LIVE_RESOURCE,
        createdAt: CREATED_AT,
        ...dates,
      };
      mockStores([resource]);
      mockResource(resource);

      const rows = Object.fromEntries(await inspectRows());

      expect(rows).toMatchObject({ Created: CREATED });
      expect(rows).not.toHaveProperty('Updated');
    });

    it('omits the Created and Updated rows when the API gives no dates', async () => {
      mockStores([LISTED_RESOURCE]);
      mockResource(LIVE_RESOURCE);

      const rows = await inspectRows();

      expect(rows.map(([label]) => label)).toEqual([
        'Status',
        'Ownership',
        'Product',
        'Integration',
        'Resource ID',
        'Dashboard',
      ]);
    });

    it('adds `createdAt` and `updatedAt` to the JSON as the API values', async () => {
      mockStores([
        { ...LISTED_RESOURCE, createdAt: CREATED_AT, updatedAt: CREATED_AT },
      ]);
      mockResource({
        ...LIVE_RESOURCE,
        createdAt: CREATED_AT,
        updatedAt: UPDATED_AT,
      });

      const json = await inspectJson();

      expect(json.resource).toMatchObject({
        id: 'store_acme',
        createdAt: CREATED_AT,
        updatedAt: UPDATED_AT,
      });
      expect(client.stderr.getFullOutput()).not.toContain('Created');
    });

    it.each([
      ['null', { updatedAt: null }],
      ['absent', {}],
    ])('writes `updatedAt` as null in the JSON when the API value is %s', async (_case, dates) => {
      const resource: Resource = {
        ...LIVE_RESOURCE,
        createdAt: CREATED_AT,
        ...dates,
      };
      mockStores([resource]);
      mockResource(resource);

      const json = await inspectJson();

      expect(json.resource.createdAt).toBe(CREATED_AT);
      expect(json.resource).toHaveProperty('updatedAt', null);
    });
  });
  describe('credential types', () => {
    const ROTATE_HINT =
      'To change its credential types, run `vercel integration resource secrets rotate my-acme --credential-types oidc`.';

    function rows(): Record<string, string> {
      const lines = stripVTControlCharacters(
        client.stderr.getFullOutput()
      ).split('\n');
      return Object.fromEntries(
        lines
          .map(line => /^\s+(.+?)\s{2,}(.*)$/.exec(line))
          .filter((match): match is RegExpExecArray => match !== null)
          .map(([, label, value]) => [label, value])
      );
    }

    async function run(...extra: string[]) {
      client.setArgv('integration-resource', 'inspect', 'my-acme', ...extra);
      const exitCode = await integrationResourceCommand(client);
      expect(exitCode).toEqual(0);
    }

    it('shows the credential types and offers the change the integration allows', async () => {
      const resource: Resource = {
        ...LIVE_RESOURCE,
        credentialTypes: ['static', 'oidc'],
        capabilities: {
          secretRotation: { maxDelayHours: 24 },
          credentialTypesTransitions: [['oidc']],
        },
      };
      mockStores([LISTED_RESOURCE]);
      mockResource(resource);

      await run();

      expect(rows()['Credential Types']).toBe(
        'Long-lived secrets and OIDC tokens'
      );
      expect(stripVTControlCharacters(client.stderr.getFullOutput())).toContain(
        ROTATE_HINT
      );
    });

    it('shows a pending change and offers no other', async () => {
      const resource: Resource = {
        ...LIVE_RESOURCE,
        credentialTypes: ['static', 'oidc'],
        credentialTypesTransition: {
          to: ['oidc'],
          requestedAt: Date.UTC(2026, 10, 30),
        },
        capabilities: {
          secretRotation: { maxDelayHours: 24 },
          credentialTypesTransitions: [['oidc']],
        },
      };
      mockStores([LISTED_RESOURCE]);
      mockResource(resource);

      await run();

      expect(rows()['Credential Types']).toMatch(
        /^Long-lived secrets and OIDC tokens \(changing to OIDC tokens only, requested .+\)$/
      );
      expect(client.stderr.getFullOutput()).not.toContain(
        'To change its credential types'
      );
    });

    it('shows no row and no hint when the API returns no credential types', async () => {
      mockStores([LISTED_RESOURCE]);
      mockResource(LIVE_RESOURCE);

      await run();

      expect(rows()).not.toHaveProperty('Credential Types');
      expect(client.stderr.getFullOutput()).not.toContain(
        'To change its credential types'
      );
    });

    it('adds the credential types and the latest change to the JSON', async () => {
      const transition = {
        to: ['oidc' as const],
        requestedAt: 1,
        completedAt: 2,
      };
      mockStores([LISTED_RESOURCE]);
      mockResource({
        ...LIVE_RESOURCE,
        credentialTypes: ['oidc'],
        credentialTypesTransition: transition,
      });

      await run('--json');

      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.resource).toMatchObject({
        credentialTypes: ['oidc'],
        credentialTypesTransition: transition,
      });
    });

    it('shows pending secret rotation state', async () => {
      mockStores([LISTED_RESOURCE]);
      mockResource({
        ...LIVE_RESOURCE,
        secretRotationRequestedAt: Date.UTC(2026, 11, 1, 12, 0),
        secretRotationCompletedAt: Date.UTC(2026, 11, 1, 11, 0),
      });

      await run();

      expect(rows()['Secret Rotation']).toMatch(/^Pending \(requested .+\)$/);
    });

    it('shows completed secret rotation state', async () => {
      mockStores([LISTED_RESOURCE]);
      mockResource({
        ...LIVE_RESOURCE,
        secretRotationRequestedAt: Date.UTC(2026, 11, 1, 12, 0),
        secretRotationCompletedAt: Date.UTC(2026, 11, 1, 12, 5),
      });

      await run();

      expect(rows()['Secret Rotation']).toMatch(/^Completed .+$/);
    });

    it('hides secret rotation row when no rotation was requested', async () => {
      mockStores([LISTED_RESOURCE]);
      mockResource({
        ...LIVE_RESOURCE,
        secretRotationCompletedAt: Date.UTC(2026, 11, 1, 12, 5),
      });

      await run();

      expect(rows()).not.toHaveProperty('Secret Rotation');
    });

    it('includes secret rotation timestamps in JSON output', async () => {
      const requestedAt = Date.UTC(2026, 11, 1, 12, 0);
      const completedAt = Date.UTC(2026, 11, 1, 12, 5);
      mockStores([LISTED_RESOURCE]);
      mockResource({
        ...LIVE_RESOURCE,
        secretRotationRequestedAt: requestedAt,
        secretRotationCompletedAt: completedAt,
      });

      await run('--json');

      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.resource.secretRotation).toEqual({
        requestedAt,
        completedAt,
      });
    });
  });
});
