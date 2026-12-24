import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import open from 'open';
import integrationCommand from '../../../../src/commands/integration';
import install from '../../../../src/commands/install';
import { client } from '../../../mocks/client';
import { useAutoProvision } from '../../../mocks/integration';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

vi.mock('open', () => ({ default: vi.fn().mockResolvedValue(undefined) }));

const openMock = vi.mocked(open);

/** Offers long-lived secrets and OIDC tokens, or OIDC tokens only. */
const CHOICE = 'acme-credential-types';

beforeEach(() => {
  openMock.mockReset().mockResolvedValue(undefined as never);
  vi.spyOn(Math, 'random').mockReturnValue(0);
  useUser();
  const teams = useTeams('team_dummy');
  const team = Array.isArray(teams) ? teams[0] : teams.teams[0];
  client.config.currentTeam = team.id;
});

afterEach(() => {
  vi.restoreAllMocks();
});

function exitThrows() {
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit:${code ?? 0}`);
  }) as () => never);
}

describe('integration add --credential-types', () => {
  it('creates the resource with the credential types passed', async () => {
    const { requestBodies } = useAutoProvision();
    client.setArgv('integration', 'add', CHOICE, '--credential-types', 'oidc');

    await expect(integrationCommand(client)).resolves.toEqual(0);

    expect(requestBodies).toHaveLength(1);
    expect(requestBodies[0]).toMatchObject({ credentialTypes: ['oidc'] });
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('Credential Types: OIDC tokens only');
    expect(stderr).not.toContain('Credential types?');
  });

  it('accepts both types separated by a comma or repeated', async () => {
    const { requestBodies } = useAutoProvision();
    client.setArgv(
      'integration',
      'add',
      CHOICE,
      '--credential-types',
      'oidc,static'
    );
    await expect(integrationCommand(client)).resolves.toEqual(0);
    expect(requestBodies[0]).toMatchObject({
      credentialTypes: ['oidc', 'static'],
    });
    expect(client.stderr.getFullOutput()).toContain(
      'Credential Types: Long-lived secrets and OIDC tokens'
    );
  });

  it('works through `vercel install` too', async () => {
    const { requestBodies } = useAutoProvision();
    client.setArgv('install', CHOICE, '--credential-types', 'oidc');
    await expect(install(client)).resolves.toEqual(0);
    expect(requestBodies[0]).toMatchObject({ credentialTypes: ['oidc'] });
  });

  it('rejects an unknown credential type before anything is sent', async () => {
    const { requestBodies } = useAutoProvision();
    client.setArgv(
      'integration',
      'add',
      CHOICE,
      '--credential-types',
      'password'
    );

    await expect(integrationCommand(client)).resolves.toEqual(2);

    expect(client.stderr.getFullOutput()).toContain(
      'Unknown credential type "password" for --credential-types. Use static or oidc.'
    );
    expect(requestBodies).toHaveLength(0);
  });

  it('rejects a repeated credential type', async () => {
    const { requestBodies } = useAutoProvision();
    client.setArgv(
      'integration',
      'add',
      CHOICE,
      '--credential-types',
      'oidc',
      '--credential-types',
      'oidc'
    );
    await expect(integrationCommand(client)).resolves.toEqual(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Each credential type can be passed only once.'
    );
    expect(requestBodies).toHaveLength(0);
  });

  it('fails before installing when the integration offers no choice', async () => {
    const { requestBodies } = useAutoProvision({ withInstallation: false });
    client.setArgv('integration', 'add', 'acme', '--credential-types', 'oidc');

    await expect(integrationCommand(client)).resolves.toEqual(2);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      "Can't install acme with --credential-types. It doesn't offer a choice of credential types to"
    );
    expect(stderr).toContain('vercel integration add acme\n');
    expect(stderr).not.toContain('Terms');
    expect(requestBodies).toHaveLength(0);
    expect(openMock).not.toHaveBeenCalled();
  });

  it('fails before installing when the set is not one the integration offers', async () => {
    const { requestBodies } = useAutoProvision({ withInstallation: false });
    client.setArgv(
      'integration',
      'add',
      CHOICE,
      '--credential-types',
      'static'
    );

    await expect(integrationCommand(client)).resolves.toEqual(2);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      `Can't install ${CHOICE} with credential types static. It offers static,oidc or oidc.`
    );
    expect(stderr).toContain(
      `vercel integration add ${CHOICE} --credential-types static,oidc`
    );
    expect(stderr).toContain(
      `vercel integration add ${CHOICE} --credential-types oidc`
    );
    expect(requestBodies).toHaveLength(0);
    expect(openMock).not.toHaveBeenCalled();
  });

  it('reports the offered sets as JSON when non-interactive', async () => {
    exitThrows();
    const { requestBodies } = useAutoProvision();
    client.stdin.isTTY = false;
    client.nonInteractive = true;
    client.setArgv(
      'integration',
      'add',
      CHOICE,
      '--credential-types',
      'static',
      '--non-interactive'
    );

    await expect(integrationCommand(client)).rejects.toThrow('exit:2');

    const payload = JSON.parse(client.stdout.getFullOutput().trim());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      data: { credentialTypesCreate: [['static', 'oidc'], ['oidc']] },
    });
    expect(payload.next.map((step: { when: string }) => step.when)).toEqual([
      'Long-lived secrets and OIDC tokens',
      'OIDC tokens only',
    ]);
    expect(payload.next[1].command).toBe(
      `vercel --non-interactive integration add ${CHOICE} --credential-types oidc`
    );
    expect(requestBodies).toHaveLength(0);
  });

  it('includes the credential types in the JSON result', async () => {
    useAutoProvision();
    client.setArgv(
      'integration',
      'add',
      CHOICE,
      '--credential-types',
      'oidc',
      '--format=json'
    );

    await expect(integrationCommand(client)).resolves.toEqual(0);

    const json = JSON.parse(client.stdout.getFullOutput());
    expect(json.resource.credentialTypes).toEqual(['oidc']);
  });
});

describe('integration add credential types prompt', () => {
  it('asks in a terminal, with long-lived secrets as the default', async () => {
    const { requestBodies } = useAutoProvision();
    client.setArgv('integration', 'add', CHOICE);
    const exitCode = integrationCommand(client);

    await expect(client.stderr).toOutput('Credential types?');
    client.stdin.write('\n');

    await expect(exitCode).resolves.toEqual(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Long-lived secrets and OIDC tokens (default)'
    );
    expect(requestBodies[0]).toMatchObject({
      credentialTypes: ['static', 'oidc'],
    });
  });

  it('sends the set chosen in the prompt', async () => {
    const { requestBodies } = useAutoProvision();
    client.setArgv('integration', 'add', CHOICE);
    const exitCode = integrationCommand(client);

    await expect(client.stderr).toOutput('Credential types?');
    client.stdin.write('\x1B[B');
    client.stdin.write('\n');

    await expect(exitCode).resolves.toEqual(0);
    expect(requestBodies[0]).toMatchObject({ credentialTypes: ['oidc'] });
  });

  it("doesn't ask without a terminal and leaves the default to the API", async () => {
    const { requestBodies } = useAutoProvision();
    client.stdin.isTTY = false;
    client.setArgv('integration', 'add', CHOICE);

    await expect(integrationCommand(client)).resolves.toEqual(0);

    expect(client.stderr.getFullOutput()).not.toContain('Credential types?');
    expect(requestBodies[0]).not.toHaveProperty('credentialTypes');
  });

  it("doesn't ask when the integration offers no choice", async () => {
    const { requestBodies } = useAutoProvision();
    client.setArgv('integration', 'add', 'acme');

    await expect(integrationCommand(client)).resolves.toEqual(0);

    expect(client.stderr.getFullOutput()).not.toContain('Credential types?');
    expect(requestBodies[0]).not.toHaveProperty('credentialTypes');
  });

  it('records the option and how the credential types were chosen', async () => {
    useAutoProvision();
    client.setArgv('integration', 'add', CHOICE, '--credential-types', 'oidc');

    await expect(integrationCommand(client)).resolves.toEqual(0);

    const events = client.telemetryEventStore.readonlyEvents;
    expect(
      events.find(event => event.key === 'option:credential-types')?.value
    ).toBe('oidc');
    const choice = events.find(
      event => event.key === 'output:marketplace_checkout_credential_types'
    );
    expect(JSON.parse(String(choice?.value))).toMatchObject({
      credential_types: 'oidc',
      credential_types_selection_method: 'cli_flag',
    });
  });
});

describe('integration add credential types with a browser setup', () => {
  it('tells the person to choose the credential types again there', async () => {
    useAutoProvision({ responseKey: 'metadata' });
    client.setArgv(
      'integration',
      'add',
      CHOICE,
      '--credential-types',
      'oidc',
      '-m',
      'region=us-east-1'
    );

    await expect(integrationCommand(client)).resolves.toEqual(1);

    expect(client.stderr.getFullOutput()).toContain(
      "The browser setup doesn't receive the credential types. Choose OIDC tokens only again under Credential Types there."
    );
  });
});
