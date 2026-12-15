import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import integrationResourceCommand from '../../../../src/commands/integration-resource';
import integrationCommand from '../../../../src/commands/integration';
import { client } from '../../../mocks/client';
import { type Team, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import type { Resource } from '../../../../src/util/integration-resource/types';

const ROTATE_PATH =
  '/v1/integrations/installations/icfg_acme/resources/store_acme/secrets/rotate';

const RESOURCE: Resource = {
  id: 'store_acme',
  type: 'integration',
  name: 'my-acme',
  status: 'available',
  externalResourceId: 'ext_acme',
  product: {
    name: 'Acme',
    slug: 'acme',
    integrationConfigurationId: 'icfg_acme',
  },
  credentialTypes: ['static', 'oidc'],
  capabilities: {
    secretRotation: { maxDelayHours: 24 },
    credentialTypesTransitions: [['oidc']],
  },
};

interface RotateResponse {
  status: number;
  body?: unknown;
}

/**
 * Mocks the stores and the rotate endpoint. Returns the bodies the rotate
 * endpoint received, one per request.
 */
function useResource(
  resource: Resource = RESOURCE,
  response: RotateResponse = { status: 200, body: { sync: true } }
) {
  const rotations: unknown[] = [];
  client.scenario.get('/:version/storage/stores', (_req, res) => {
    res.json({ stores: [resource] });
  });
  client.scenario.get('/:version/storage/stores/:id', (_req, res) => {
    res.json({ store: resource });
  });
  client.scenario.post(ROTATE_PATH, (req, res) => {
    rotations.push(req.body);
    res.status(response.status);
    if (response.body === undefined) {
      res.end();
    } else {
      res.json(response.body);
    }
  });
  return rotations;
}

function rotate(...args: string[]) {
  client.setArgv(
    'integration',
    'resource',
    'secrets',
    'rotate',
    'my-acme',
    ...args
  );
  return integrationCommand(client);
}

/** Runs as an agent, which approves only with `--confirm-name`. */
function asAgent() {
  client.isAgent = true;
  client.nonInteractive = true;
  client.stdin.isTTY = false;
  client.stdout.isTTY = false;
}

function stderr(): string {
  return stripVTControlCharacters(client.stderr.getFullOutput());
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('integration resource secrets rotate', () => {
  let team: Team;

  beforeEach(() => {
    useUser();
    const teams = useTeams('team_dummy');
    team = Array.isArray(teams) ? teams[0] : teams.teams[0];
    client.config.currentTeam = team.id;
  });

  describe('approval', () => {
    it('asks a person in a terminal and rotates on yes', async () => {
      const rotations = useResource();
      const exitCode = rotate();

      await expect(client.stderr).toOutput('(y/N)');
      client.stdin.write('y\n');

      expect(await exitCode).toEqual(0);
      expect(rotations).toEqual([
        { delayOldSecretsExpirationHours: 1, source: 'cli' },
      ]);
      const out = stderr();
      expect(out).toContain('Rotate secrets for resource');
      expect(out).toContain(
        'Its current secrets stop working 1 hour after the new ones are issued.'
      );
      expect(out).toMatch(/✓ Rotated\s+my-acme/);
      expect(out).toMatch(
        /Old Secrets\s+Stop working 1 hour after the new ones are issued/
      );
      expect(out).not.toContain('Credential Types');
    });

    it('rotates nothing when the person answers no', async () => {
      const rotations = useResource();
      const exitCode = rotate();

      await expect(client.stderr).toOutput('(y/N)');
      client.stdin.write('n\n');

      expect(await exitCode).not.toEqual(0);
      expect(rotations).toEqual([]);
    });

    it('stops an agent without --confirm-name and shows the change', async () => {
      const rotations = useResource();
      asAgent();

      expect(await rotate('--credential-types', 'oidc', '--yes')).toEqual(2);

      expect(rotations).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'change',
          target: 'my-acme',
          effects: expect.arrayContaining([
            'Changes it to accept OIDC tokens only.',
            'This is the final rotation for my-acme. Once the old secrets expire, no long-lived secrets remain and connections must use OIDC tokens.',
            'This cannot be undone.',
          ]),
        },
      });
      expect(payload.next[0].command).toContain('--confirm-name my-acme');
    });

    it('rotates for an agent with --confirm-name and prints the resource ID', async () => {
      const rotations = useResource();
      asAgent();

      expect(
        await rotate(
          '--credential-types',
          'oidc',
          '--confirm-name',
          'my-acme',
          '--message',
          'Moving to OIDC'
        )
      ).toEqual(0);

      expect(rotations).toEqual([
        {
          delayOldSecretsExpirationHours: 1,
          source: 'cli',
          reason: 'Moving to OIDC',
          credentialTypes: ['oidc'],
        },
      ]);
      expect(client.stdout.getFullOutput()).toBe('store_acme\n');
      expect(stderr()).toMatch(
        /Credential Types\s+Long-lived secrets and OIDC tokens → OIDC tokens only \(pending\)/
      );
    });

    it('rotates nothing when --confirm-name names another resource', async () => {
      const rotations = useResource();

      expect(await rotate('--confirm-name', 'other')).toEqual(2);

      expect(rotations).toEqual([]);
    });
  });

  describe('--json', () => {
    it('writes one result document', async () => {
      useResource();
      asAgent();

      expect(
        await rotate(
          '--credential-types',
          'oidc',
          '--confirm-name',
          'my-acme',
          '--json'
        )
      ).toEqual(0);

      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json).toMatchObject({
        resource: {
          id: 'store_acme',
          name: 'my-acme',
          credentialTypes: ['static', 'oidc'],
        },
        credentialTypesTransition: { to: ['oidc'] },
        delayOldSecretsExpirationHours: 1,
        outcome: 'rotated',
        next: [
          {
            command: 'vercel integration resource inspect my-acme',
            when: 'See whether the change of credential types completed',
          },
        ],
      });
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('reports an accepted rotation the provider finishes later', async () => {
      useResource(RESOURCE, { status: 202, body: { sync: false } });
      asAgent();

      expect(await rotate('--confirm-name', 'my-acme', '--json')).toEqual(0);

      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json).toMatchObject({
        outcome: 'accepted',
        credentialTypesTransition: null,
      });
    });

    it('writes an error document for a usage error', async () => {
      useResource();
      asAgent();

      expect(await rotate('--credential-types', 'password', '--json')).toEqual(
        2
      );

      expect(client.stdout.getFullOutput()).toBe('');
      expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message:
          'Unknown credential type "password" for --credential-types. Use static or oidc.',
      });
    });
  });

  it("doesn't show a check mark for a rotation the provider finishes later", async () => {
    useResource(RESOURCE, { status: 202, body: { sync: false } });

    expect(await rotate('--confirm-name', 'my-acme')).toEqual(0);

    const out = stderr();
    expect(out).not.toContain('✓');
    expect(out).toMatch(/Requested\s+Secrets rotation for my-acme/);
    expect(out).toContain('The provider issues the new secrets later.');
  });

  describe('credential types', () => {
    it('resends a pending change with every rotation', async () => {
      const rotations = useResource({
        ...RESOURCE,
        credentialTypesTransition: { to: ['oidc'], requestedAt: 1 },
      });
      asAgent();

      expect(await rotate()).toEqual(2);
      expect(JSON.parse(client.stdout.getFullOutput()).data.effects).toContain(
        'Resends the pending change to OIDC tokens only.'
      );

      expect(await rotate('--confirm-name', 'my-acme')).toEqual(0);
      expect(rotations).toEqual([
        expect.objectContaining({ credentialTypes: ['oidc'] }),
      ]);
    });

    it('accepts the pending change passed again', async () => {
      const rotations = useResource({
        ...RESOURCE,
        credentialTypesTransition: { to: ['oidc'], requestedAt: 1 },
      });

      expect(
        await rotate('--credential-types', 'oidc', '--confirm-name', 'my-acme')
      ).toEqual(0);
      expect(rotations).toEqual([
        expect.objectContaining({ credentialTypes: ['oidc'] }),
      ]);
    });

    it('refuses a different change while one is pending', async () => {
      const rotations = useResource({
        ...RESOURCE,
        credentialTypesTransition: { to: ['oidc'], requestedAt: 1 },
      });

      expect(
        await rotate(
          '--credential-types',
          'static',
          '--confirm-name',
          'my-acme'
        )
      ).toEqual(1);

      expect(rotations).toEqual([]);
      expect(stderr()).toContain(
        "Can't change my-acme to long-lived secrets only. A change to OIDC tokens only is pending, and only that change can be requested again."
      );
    });

    it('refuses the credential types the resource already accepts', async () => {
      const rotations = useResource();

      expect(
        await rotate(
          '--credential-types',
          'static,oidc',
          '--confirm-name',
          'my-acme'
        )
      ).toEqual(1);

      expect(rotations).toEqual([]);
      expect(stderr()).toContain(
        "Can't change my-acme to long-lived secrets and OIDC tokens. It already accepts them."
      );
    });

    it('lists the changes the integration offers', async () => {
      const rotations = useResource();

      expect(
        await rotate(
          '--credential-types',
          'static',
          '--confirm-name',
          'my-acme'
        )
      ).toEqual(2);

      expect(rotations).toEqual([]);
      const out = stderr();
      expect(out).toContain(
        "Can't change my-acme to long-lived secrets only. It can change to OIDC tokens only."
      );
      expect(out).toContain(
        'vercel integration resource secrets rotate my-acme --credential-types oidc'
      );
    });

    it('says when the integration offers no change', async () => {
      const rotations = useResource({
        ...RESOURCE,
        capabilities: { secretRotation: { maxDelayHours: 24 } },
      });

      expect(
        await rotate('--credential-types', 'oidc', '--confirm-name', 'my-acme')
      ).toEqual(2);

      expect(rotations).toEqual([]);
      expect(stderr()).toContain(
        "Its integration doesn't offer a change of credential types to it."
      );
    });

    it('refuses a resource without long-lived secrets', async () => {
      const rotations = useResource({
        ...RESOURCE,
        credentialTypes: ['oidc'],
        capabilities: { secretRotation: false },
      });

      expect(await rotate('--confirm-name', 'my-acme')).toEqual(1);

      expect(rotations).toEqual([]);
      expect(stderr()).toContain(
        "Can't rotate secrets for my-acme. It has no long-lived secrets: it accepts OIDC tokens only."
      );
    });

    it("refuses when the integration doesn't support rotation", async () => {
      const rotations = useResource({
        ...RESOURCE,
        capabilities: { secretRotation: false },
      });

      expect(await rotate('--confirm-name', 'my-acme')).toEqual(1);

      expect(rotations).toEqual([]);
      expect(stderr()).toContain(
        "Its integration doesn't support secrets rotation for it."
      );
    });
  });

  describe('--delay-old-secrets-expiration', () => {
    it.each([
      ['0', 0],
      ['24h', 24],
      ['2h', 2],
    ])('sends %s as %i hours', async (value, hours) => {
      const rotations = useResource();

      expect(
        await rotate(
          '--delay-old-secrets-expiration',
          value,
          '--confirm-name',
          'my-acme'
        )
      ).toEqual(0);

      expect(rotations).toEqual([
        expect.objectContaining({ delayOldSecretsExpirationHours: hours }),
      ]);
    });

    it('rejects a duration that is not whole hours', async () => {
      const rotations = useResource();

      expect(
        await rotate(
          '--delay-old-secrets-expiration',
          '90m',
          '--confirm-name',
          'my-acme'
        )
      ).toEqual(2);

      expect(rotations).toEqual([]);
      expect(stderr()).toContain(
        '--delay-old-secrets-expiration must be a whole number of hours'
      );
    });

    it('rejects a delay above what the integration allows', async () => {
      const rotations = useResource();

      expect(
        await rotate(
          '--delay-old-secrets-expiration',
          '48h',
          '--confirm-name',
          'my-acme'
        )
      ).toEqual(2);

      expect(rotations).toEqual([]);
      expect(stderr()).toContain(
        "Can't delay when my-acme's old secrets expire by 48 hours. Its integration allows at most 24 hours."
      );
    });

    it('expires the old secrets at once when the integration allows no delay', async () => {
      const rotations = useResource({
        ...RESOURCE,
        capabilities: {
          secretRotation: {
            maxDelayHours: 0,
            customRotationWarning: 'Acme apps reconnect within a minute.',
          },
        },
      });
      asAgent();

      expect(await rotate()).toEqual(2);
      expect(JSON.parse(client.stdout.getFullOutput()).data.effects).toEqual(
        expect.arrayContaining([
          'Its current secrets stop working right away.',
          'The provider says: Acme apps reconnect within a minute.',
        ])
      );

      expect(await rotate('--confirm-name', 'my-acme')).toEqual(0);
      expect(rotations).toEqual([
        expect.objectContaining({ delayOldSecretsExpirationHours: 0 }),
      ]);
    });
  });

  describe('errors', () => {
    it('says the rotation happened when connected projects kept the old secrets', async () => {
      const rotations = useResource(RESOURCE, {
        status: 409,
        body: {
          error: {
            code: 'secrets_env_var_conflicts',
            message: 'Secrets were rotated but not applied to 1 project',
          },
        },
      });

      expect(await rotate('--confirm-name', 'my-acme')).toEqual(1);

      expect(rotations).toHaveLength(1);
      const out = stderr();
      expect(out).toContain(
        'Rotated secrets for my-acme, but some connected projects still have the old ones.'
      );
      expect(out).toContain(
        'Vercel API: Secrets were rotated but not applied to 1 project'
      );
      expect(out).toContain(
        `https://vercel.com/${team.slug}/~/stores/integration/store_acme`
      );
    });

    it('shows the API reason when the API refuses the rotation', async () => {
      useResource(RESOURCE, {
        status: 400,
        body: {
          error: {
            code: 'bad_request',
            message: 'Requested delay of exceeds the maximum allowed',
          },
        },
      });

      expect(await rotate('--confirm-name', 'my-acme')).toEqual(1);

      const out = stderr();
      expect(out).toContain("Couldn't rotate secrets for my-acme.");
      expect(out).toContain(
        'Vercel API: Requested delay of exceeds the maximum allowed'
      );
    });

    it('never sends the rotation twice when the outcome is unknown', async () => {
      const rotations = useResource(RESOURCE, { status: 500 });
      asAgent();

      expect(await rotate('--confirm-name', 'my-acme', '--json')).toEqual(1);

      expect(rotations).toHaveLength(1);
      expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'unknown_outcome',
        retryable: false,
        next: [{ command: 'vercel integration resource inspect my-acme' }],
      });
    });

    it('fails when the resource is not found', async () => {
      const rotations = useResource();
      client.setArgv(
        'integration',
        'resource',
        'secrets',
        'rotate',
        'missing',
        '--confirm-name',
        'missing'
      );

      expect(await integrationCommand(client)).toEqual(1);
      expect(rotations).toEqual([]);
      expect(stderr()).toContain(
        `Couldn't find resource missing in ${team.slug}.`
      );
    });

    it('needs a resource', async () => {
      client.setArgv('integration', 'resource', 'secrets', 'rotate');

      expect(await integrationCommand(client)).toEqual(2);
      expect(stderr()).toContain("Can't rotate secrets without a resource.");
    });

    it('rejects an unknown secrets subcommand', async () => {
      client.setArgv('integration', 'resource', 'secrets', 'sync', 'my-acme');

      expect(await integrationCommand(client)).toEqual(2);
    });
  });

  it('runs as `vercel integration-resource secrets rotate`', async () => {
    const rotations = useResource();
    client.setArgv(
      'integration-resource',
      'secrets',
      'rotate',
      'my-acme',
      '--confirm-name',
      'my-acme'
    );

    expect(await integrationResourceCommand(client)).toEqual(0);
    expect(rotations).toHaveLength(1);
  });

  it('records the subcommands and options without their values', async () => {
    useResource();

    expect(
      await rotate(
        '--credential-types',
        'oidc',
        '--message',
        'secret reason',
        '--confirm-name',
        'my-acme'
      )
    ).toEqual(0);

    const events = Object.fromEntries(
      client.telemetryEventStore.readonlyEvents.map(({ key, value }) => [
        key,
        value,
      ])
    );
    expect(events).toMatchObject({
      'subcommand:secrets': 'secrets',
      'subcommand:rotate': 'rotate',
      'argument:resource': '[REDACTED]',
      'option:credential-types': 'oidc',
      'option:message': '[REDACTED]',
      'option:confirm-name': '[REDACTED]',
      'output:outcome': 'rotated',
    });
  });
});
