import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import integrationResourceCommand from '../../../../src/commands/integration-resource';
import { printCommandHelp } from '../../../../src/commands/print-command-help';
import { performDeviceCodeFlow } from '../../../../src/commands/login/future';
import {
  type FetchDispatcher,
  setFetchDispatcher,
} from '../../../../src/util/fetch';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { type Team, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import type { Resource } from '../../../../src/util/integration-resource/types';

vi.mock('../../../../src/commands/login/future', () => ({
  performDeviceCodeFlow: vi.fn(),
}));

const RESOURCE: Resource = {
  id: 'store_neon',
  type: 'integration',
  name: 'my-neon-db',
  status: 'available',
  ownership: 'owned',
  product: {
    name: 'Neon',
    slug: 'neon',
    integrationConfigurationId: 'icfg_neon',
  },
  projectsMetadata: [],
  externalResourceId: 'young-pine-52426100',
};

const MINTED = {
  token: 'resource-token',
  tokenType: 'bearer',
  expiresIn: 900,
  expiresAt: 1_800_000_000_000,
};

interface MintRequest {
  resourceId: string;
  query: Record<string, unknown>;
  authorization: string | undefined;
  contentType: string | undefined;
}

function mockStores(stores: Resource[]) {
  client.scenario.get('/:version/storage/stores', (_req, res) => {
    res.json({ stores });
  });
}

function mockMint(
  respond: (
    res: {
      status: (code: number) => { json: (body: unknown) => void };
      json: (body: unknown) => void;
      setHeader: (name: string, value: string) => void;
    },
    attempt: number
  ) => void = res => res.json(MINTED)
): MintRequest[] {
  const requests: MintRequest[] = [];
  client.scenario.post(
    '/v1/integrations/resources/:resourceId/token',
    (req, res) => {
      requests.push({
        resourceId: req.params.resourceId,
        query: { ...req.query },
        authorization: req.headers.authorization,
        contentType: req.headers['content-type'],
      });
      respond(res, requests.length);
    }
  );
  return requests;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(performDeviceCodeFlow).mockReset();
  setFetchDispatcher(undefined);
});

describe('integration-resource token', () => {
  let team: Team;

  beforeEach(() => {
    useUser();
    const teams = useTeams('team_dummy');
    team = Array.isArray(teams) ? teams[0] : teams.teams[0];
    client.config.currentTeam = team.id;
  });

  it('mints as the logged-in user and prints only the token', async () => {
    mockStores([RESOURCE]);
    const requests = mockMint();

    client.setArgv('integration-resource', 'token', 'my-neon-db');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(0);
    expect(client.stdout.getFullOutput()).toEqual('resource-token\n');
    expect(requests).toEqual([
      {
        resourceId: 'store_neon',
        query: { teamId: team.id },
        authorization: expect.stringMatching(/^Bearer /),
        contentType: 'application/json',
      },
    ]);
    expect(requests[0]?.authorization).not.toEqual('Bearer oidc-token');
  });

  it('accepts the resource ID as well as its name', async () => {
    mockStores([RESOURCE]);
    const requests = mockMint();

    client.setArgv('integration-resource', 'token', 'store_neon');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(0);
    expect(requests[0]?.resourceId).toEqual('store_neon');
  });

  it('passes the requested role', async () => {
    mockStores([RESOURCE]);
    const requests = mockMint();

    client.setArgv(
      'integration',
      'resource',
      'token',
      'my-neon-db',
      '--role',
      'readonly'
    );
    const { default: integrationCommand } = await import(
      '../../../../src/commands/integration'
    );
    const exitCode = await integrationCommand(client);

    expect(exitCode).toEqual(0);
    expect(requests[0]?.query).toEqual({ teamId: team.id, role: 'readonly' });
  });

  it('prints the token and its expiry as JSON', async () => {
    mockStores([RESOURCE]);
    mockMint();

    client.setArgv('integration-resource', 'token', 'my-neon-db', '--json');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual(MINTED);
  });

  it('mints as a project with its Development OIDC token', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_web',
      name: 'web',
      accountId: team.id,
    });
    client.scenario.post('/projects/:projectId/token', (_req, res) => {
      res.json({ token: 'oidc-token' });
    });
    mockStores([RESOURCE]);
    const requests = mockMint();

    client.setArgv(
      'integration-resource',
      'token',
      'my-neon-db',
      '--project',
      'web'
    );
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(0);
    expect(client.stdout.getFullOutput()).toEqual('resource-token\n');
    expect(requests).toEqual([
      {
        resourceId: 'store_neon',
        query: {},
        authorization: 'Bearer oidc-token',
        contentType: 'application/json',
      },
    ]);
  });

  it('sends the project mint through the configured proxy', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_web',
      name: 'web',
      accountId: team.id,
    });
    client.scenario.post('/projects/:projectId/token', (_req, res) => {
      res.json({ token: 'oidc-token' });
    });
    mockStores([RESOURCE]);
    mockMint();

    // The fake dispatcher only marks requests: drop it before answering from
    // the mock API.
    const dispatcher: FetchDispatcher = { dispatch: vi.fn() };
    setFetchDispatcher(dispatcher);
    const realFetch = globalThis.fetch;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input, init) => {
        const { dispatcher: _dispatcher, ...rest } = init ?? {};
        return realFetch(input, rest);
      });

    client.setArgv(
      'integration-resource',
      'token',
      'my-neon-db',
      '--project',
      'web'
    );
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(0);
    const mintCall = fetchSpy.mock.calls.find(([input]) =>
      String(input).includes('/v1/integrations/resources/store_neon/token')
    );
    expect(mintCall?.[1]).toMatchObject({ dispatcher });
  });

  it('suggests connecting the resource when a project mint is not found', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_web',
      name: 'web',
      accountId: team.id,
    });
    client.scenario.post('/projects/:projectId/token', (_req, res) => {
      res.json({ token: 'oidc-token' });
    });
    mockStores([RESOURCE]);
    mockMint(res =>
      res
        .status(404)
        .json({ error: { code: 'not_found', message: 'Not found' } })
    );

    client.setArgv(
      'integration-resource',
      'token',
      'my-neon-db',
      '--project',
      'web'
    );
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(1);
    const err = client.stderr.getFullOutput();
    expect(err).toContain("connected to the project's Development environment");
    expect(err).toContain(
      'integration resource connect my-neon-db web -e development'
    );
    expect(client.stdout.getFullOutput()).toEqual('');
  });

  it('points to env pull when the resource only uses static credentials', async () => {
    mockStores([RESOURCE]);
    mockMint(res =>
      res.status(409).json({
        error: {
          code: 'resource_oidc_not_enabled',
          message: 'Resource does not use OIDC tokens',
        },
      })
    );

    client.setArgv('integration-resource', 'token', 'my-neon-db');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(1);
    expect(client.stderr.getFullOutput()).toContain(
      "doesn't accept access tokens"
    );
    expect(client.stderr.getFullOutput()).toContain('env pull');
  });

  it('explains a refusal and shows the API reason as a detail', async () => {
    mockStores([RESOURCE]);
    mockMint(res =>
      res.status(403).json({
        error: {
          code: 'forbidden',
          message:
            'The resource is locked. Minting a token for it requires permission to unlock it.',
        },
      })
    );

    client.setArgv('integration-resource', 'token', 'my-neon-db');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      'Only team members who can view its secrets can get them.'
    );
    expect(stderr).toContain('Vercel API: The resource is locked.');
    expect(stderr).not.toContain('open its integration');
    expect(client.stdout.getFullOutput()).toEqual('');
  });

  it('sanitizes control characters in the API error detail', async () => {
    mockStores([RESOURCE]);
    mockMint(res =>
      res.status(403).json({
        error: {
          code: 'forbidden',
          message: '\u001b[31mLocked\u001b[0m\nRun something else',
        },
      })
    );

    client.setArgv('integration-resource', 'token', 'my-neon-db');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('Vercel API: Locked\\nRun something else');
    expect(stderr).not.toContain('\u001b[31m');
  });

  it('authenticates again and retries when the login is too old', async () => {
    client.authConfig = {
      token: 'vca_old',
      refreshToken: 'vcr_old',
      skipWrite: true,
    };
    vi.mocked(performDeviceCodeFlow).mockResolvedValueOnce({
      access_token: 'vca_new',
      expires_in: 3600,
      refresh_token: 'vcr_new',
    });
    mockStores([RESOURCE]);
    const requests = mockMint((res, attempt) => {
      if (attempt === 1) {
        res.setHeader(
          'WWW-Authenticate',
          'Bearer error="insufficient_user_authentication", acr_values="urn:vercel:loa:sudo"'
        );
        res.status(403).json({
          error: { code: 'challenge_required', message: 'Challenge required' },
        });
        return;
      }
      res.json(MINTED);
    });

    client.setArgv('integration-resource', 'token', 'my-neon-db');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(0);
    expect(requests).toHaveLength(2);
    expect(performDeviceCodeFlow).toHaveBeenCalledWith(client, {
      refreshToken: 'vcr_old',
      acrValues: 'urn:vercel:loa:sudo',
      fallbackToLoginOnStepUpFailure: true,
    });
    expect(client.stderr.getFullOutput()).toContain(
      'Getting an access token requires fresh authentication.'
    );
    expect(client.stdout.getFullOutput()).toEqual('resource-token\n');
  });

  it('asks for a new login when it cannot authenticate again non-interactively', async () => {
    client.nonInteractive = true;
    mockStores([RESOURCE]);
    const requests = mockMint(res =>
      res.status(403).json({
        error: {
          code: 'challenge_required_email_otp',
          message: 'Challenge required',
        },
      })
    );

    client.setArgv('integration-resource', 'token', 'my-neon-db');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(1);
    expect(requests).toHaveLength(1);
    expect(performDeviceCodeFlow).not.toHaveBeenCalled();
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('without fresh authentication');
    expect(stderr).toContain('vercel login');
    expect(client.stdout.getFullOutput()).toEqual('');
  });

  it('does not prompt for re-authentication when --json is passed', async () => {
    client.authConfig = {
      token: 'vca_old',
      refreshToken: 'vcr_old',
      skipWrite: true,
    };
    mockStores([RESOURCE]);
    const requests = mockMint(res => {
      res.setHeader(
        'WWW-Authenticate',
        'Bearer error="insufficient_user_authentication", acr_values="urn:vercel:loa:sudo"'
      );
      res.status(403).json({
        error: { code: 'challenge_required', message: 'Challenge required' },
      });
    });

    client.setArgv('integration-resource', 'token', 'my-neon-db', '--json');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(1);
    expect(requests).toHaveLength(1);
    expect(performDeviceCodeFlow).not.toHaveBeenCalled();
    expect(client.nonInteractive).toBe(false);
    expect(client.stderr.getFullOutput()).toContain(
      'without fresh authentication'
    );
    expect(client.stdout.getFullOutput()).toEqual('');
  });

  it('fails right away with the wait time when rate limited', async () => {
    mockStores([RESOURCE]);
    const requests = mockMint(res => {
      res.setHeader('Retry-After', '120');
      res.status(429).json({
        error: { code: 'rate_limited', message: 'Too many token requests' },
      });
    });

    client.setArgv('integration-resource', 'token', 'my-neon-db');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(1);
    expect(requests).toHaveLength(1);
    expect(client.stderr.getFullOutput()).toContain(
      'Too many requests to the Vercel API. Try again in 2 minutes.'
    );
    expect(client.stdout.getFullOutput()).toEqual('');
  });

  it('falls back to a generic wait when 429 has no Retry-After header', async () => {
    mockStores([RESOURCE]);
    const requests = mockMint(res => {
      res.status(429).json({
        error: { code: 'rate_limited', message: 'Too many token requests' },
      });
    });

    client.setArgv('integration-resource', 'token', 'my-neon-db');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(1);
    expect(requests).toHaveLength(1);
    expect(client.stderr.getFullOutput()).toContain(
      'Too many requests to the Vercel API. Try again in a few minutes.'
    );
    expect(client.stdout.getFullOutput()).toEqual('');
  });

  it('fails without a request when the resource does not exist', async () => {
    mockStores([RESOURCE]);
    const requests = mockMint();

    client.setArgv('integration-resource', 'token', 'nope');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(1);
    expect(client.stderr.getFullOutput()).toContain('No resource');
    expect(requests).toEqual([]);
  });

  it('requires a resource', async () => {
    client.setArgv('integration-resource', 'token');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(2);
  });

  it('tracks telemetry without recording values', async () => {
    mockStores([RESOURCE]);
    mockMint();

    client.setArgv(
      'integration-resource',
      'token',
      'my-neon-db',
      '--role',
      'readonly'
    );
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:token', value: 'token' },
      { key: 'argument:resource', value: '[REDACTED]' },
      { key: 'option:role', value: '[REDACTED]' },
    ]);
  });

  it.each([
    ['integration', ['resource']],
    ['integration-resource', []],
  ])('marks token as [beta] in %s help without repeating the beta notice', (commandName, tokens) => {
    expect(printCommandHelp(client, commandName, tokens)).toBe(0);
    const output = stripAnsi(client.stdout.getFullOutput());
    expect(output).toMatch(/token <resource>[\s\S]*\[beta\]/);
    expect(output).not.toContain('This command is currently in beta.');
  });

  it('notes that the command is in beta in token --help', () => {
    expect(printCommandHelp(client, 'integration', ['resource', 'token'])).toBe(
      0
    );
    const output = stripAnsi(client.stdout.getFullOutput());
    expect(output).toContain('This command is currently in beta.');
  });
});
