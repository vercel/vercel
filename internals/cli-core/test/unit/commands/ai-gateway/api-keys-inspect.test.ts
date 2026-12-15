import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import aiGateway from '../../../../src/commands/ai-gateway';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';

const sampleApiKey = {
  id: 'key_1',
  name: 'production',
  partialKey: 't7V',
  teamId: 'team_abc',
  purpose: 'ai-gateway',
  projectId: null,
  expiresAt: null,
  activeAt: 1700000000000,
  createdAt: 1700000000000,
  createdBy: 'user_1',
  leakedAt: null,
  leakedUrl: null,
  createdByAppId: null,
  quota: {
    quotaEntityId: 'quota_1',
    limitAmount: 500,
    currentSpend: 42,
    currentByokSpend: 0,
    includeByokInQuota: false,
    refreshPeriod: 'monthly',
    active: true,
    archived: false,
    alertThresholds: [75, 100],
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
  },
};

function useGetApiKey(
  apiKey: unknown = sampleApiKey,
  id = 'key_1',
  // `null` omits the field, like an API that predates `includeQuota`.
  quotaLookup: string | null = 'ok'
) {
  const queries: Record<string, unknown>[] = [];
  client.scenario.get(`/v1/api-keys/${id}`, (req, res) => {
    queries.push(req.query as Record<string, unknown>);
    res.json({ apiKey, quotaLookup: quotaLookup ?? undefined });
  });
  return queries;
}

const apiKeyDefault = {
  scopeType: 'api-key',
  limitAmount: 50,
  refreshPeriod: 'monthly',
  active: true,
  createdAt: 1,
  updatedAt: 2,
};

function useApiKeyDefault(defaults: unknown[] = [apiKeyDefault]) {
  client.scenario.get('/ai-gateway/budgets/defaults/list', (_req, res) => {
    res.json({ defaults });
  });
}

function budgetRow() {
  const row = client.stdout
    .getFullOutput()
    .split('\n')
    .find(line => line.trim().startsWith('budget'));
  return row?.trim().split(/\s{2,}/);
}

function useGetNotFound(id = 'missing') {
  client.scenario.get(`/v1/api-keys/${id}`, (_req, res) => {
    res
      .status(404)
      .json({ error: { code: 'not_found', message: 'API key not found.' } });
  });
}

describe('ai-gateway api-keys inspect', () => {
  describe('--help', () => {
    it('returns exit code 2', async () => {
      client.setArgv('ai-gateway', 'api-keys', 'inspect', '--help');
      const exitCode = await aiGateway(client);
      expect(exitCode).toBe(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:api-keys', value: 'api-keys' },
        { key: 'flag:help', value: 'ai-gateway api-keys:inspect' },
      ]);
    });
  });

  it('shows details including quota', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'key_1');

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('budget');
    expect(await exitCodePromise).toBe(0);
  });

  it.each([
    { metadata: { tokenPass: true }, expected: 'yes' },
    { metadata: { tokenPass: false }, expected: 'no' },
    { metadata: {}, expected: 'no' },
    { metadata: undefined, expected: 'no' },
  ])('shows token pass as $expected', async ({ metadata, expected }) => {
    const team = useTeam();
    useUser();
    useGetApiKey({ ...sampleApiKey, metadata });
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'key_1');

    expect(await aiGateway(client)).toBe(0);
    const row = client.stdout
      .getFullOutput()
      .split('\n')
      .find(line => line.trim().startsWith('token pass'));
    expect(row?.trim().split(/\s{2,}/)).toEqual(['token pass', expected]);
  });

  it('shows details for a key without a quota', async () => {
    const team = useTeam();
    useUser();
    const { quota, ...noQuota } = sampleApiKey;
    void quota;
    useGetApiKey(noQuota);
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'key_1');

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('production');
    expect(await exitCodePromise).toBe(0);
  });

  it('shows the zdr exemption for an exempt key', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey({
      ...sampleApiKey,
      metadata: { zdr: { enableNonZdrModels: true } },
    });
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'key_1');

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('zdr exempt');
    expect(await exitCodePromise).toBe(0);
  });

  it('omits the zdr row for a non-exempt key', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'key_1');

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('created by');
    expect(await exitCodePromise).toBe(0);
    expect(client.stdout.getFullOutput()).not.toContain('zdr exempt');
  });

  it('shows the bypass-all-settings exemption for a bypass-all-settings key', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey({
      ...sampleApiKey,
      metadata: { bypassAll: true },
    });
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'key_1');

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('bypass all settings');
    expect(await exitCodePromise).toBe(0);
  });

  it('omits the bypass-all-settings row for a normal key', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'key_1');

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('created by');
    expect(await exitCodePromise).toBe(0);
    expect(client.stdout.getFullOutput()).not.toContain('bypass all settings');
  });

  it('requires an id', async () => {
    useUser();
    client.setArgv('ai-gateway', 'api-keys', 'inspect');
    const exitCodePromise = aiGateway(client);
    await expect(client.stderr).toOutput('expects an API key id');
    expect(await exitCodePromise).toBe(2);
  });

  it('reports a 404 as not found', async () => {
    const team = useTeam();
    useUser();
    useGetNotFound();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'missing');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('API key not found');
    expect(await exitCodePromise).toBe(1);
  });

  it.each([true, false])('preserves tokenPass=%s in JSON', async tokenPass => {
    const team = useTeam();
    useUser();
    useGetApiKey({ ...sampleApiKey, metadata: { tokenPass } });
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'api-keys',
      'inspect',
      'key_1',
      '--format',
      'json'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('"apiKey"');
    expect(await exitCodePromise).toBe(0);
    expect(
      JSON.parse(client.stdout.getFullOutput()).apiKey.metadata.tokenPass
    ).toBe(tokenPass);
  });

  it('names the api-key default for a key without a quota', async () => {
    const team = useTeam();
    useUser();
    const { quota, ...noQuota } = sampleApiKey;
    void quota;
    useGetApiKey(noQuota);
    useApiKeyDefault();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', noQuota.id);

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('$50 a month (default)');
    expect(await exitCodePromise).toBe(0);
  });

  it('asks the api for the key budget', async () => {
    const team = useTeam();
    useUser();
    const queries = useGetApiKey();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'key_1');

    expect(await aiGateway(client)).toBe(0);
    // The client also sends `teamId`.
    expect(queries).toMatchObject([{ includeQuota: 'true' }]);
  });

  it('shows the key own budget over the api-key default', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey({
      ...sampleApiKey,
      quota: { ...sampleApiKey.quota, limitAmount: 1000 },
    });
    useApiKeyDefault();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'key_1');

    expect(await aiGateway(client)).toBe(0);
    expect(budgetRow()).toEqual(['budget', '$1000 a month']);
    expect(client.stdout.getFullOutput()).not.toContain('(default)');
  });

  it.each([
    { quotaLookup: 'unavailable', label: 'unavailable' },
    { quotaLookup: null, label: 'missing' },
  ])('shows the budget as unknown when the lookup is $label', async ({
    quotaLookup,
  }) => {
    const team = useTeam();
    useUser();
    const { quota, ...noQuota } = sampleApiKey;
    void quota;
    useGetApiKey(noQuota, 'key_1', quotaLookup);
    useApiKeyDefault();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'key_1');

    expect(await aiGateway(client)).toBe(0);
    expect(budgetRow()).toEqual(['budget', 'unknown (could not be read)']);
    expect(client.stdout.getFullOutput()).not.toContain('(default)');
  });

  it('shows none when the lookup is ok and there is no default', async () => {
    const team = useTeam();
    useUser();
    const { quota, ...noQuota } = sampleApiKey;
    void quota;
    useGetApiKey(noQuota);
    useApiKeyDefault([]);
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'key_1');

    expect(await aiGateway(client)).toBe(0);
    expect(budgetRow()).toEqual(['budget', 'none']);
  });

  it('shows the budget as unknown when the defaults cannot be read', async () => {
    const team = useTeam();
    useUser();
    const { quota, ...noQuota } = sampleApiKey;
    void quota;
    useGetApiKey(noQuota);
    client.scenario.get('/ai-gateway/budgets/defaults/list', (_req, res) => {
      res.status(500).json({ error: { code: 'internal', message: 'boom' } });
    });
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'inspect', 'key_1');

    expect(await aiGateway(client)).toBe(0);
    expect(budgetRow()).toEqual(['budget', 'unknown (could not be read)']);
  });

  it('includes quotaLookup in JSON', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey(sampleApiKey, 'key_1', 'unavailable');
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'api-keys',
      'inspect',
      'key_1',
      '--format',
      'json'
    );

    expect(await aiGateway(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).quotaLookup).toBe(
      'unavailable'
    );
  });
});
