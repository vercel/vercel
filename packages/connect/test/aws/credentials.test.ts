import type {
  AwsCredentialIdentity,
  AwsCredentialIdentityProvider,
} from '@smithy/types';
import { getVercelOidcToken } from '@vercel/oidc';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from 'vitest';
import {
  connectAwsCredentialsProvider,
  getAwsCredentials,
  type ConnectAwsCredentials,
  type ConnectAwsCredentialsParams,
} from '../../src/aws/index.js';
import {
  ConnectError,
  getToken,
  type ConnectOptions,
} from '../../src/token.js';

vi.mock('@vercel/oidc', () => ({
  getVercelOidcToken: vi.fn(),
}));

const ROLE_ARN = 'arn:aws:iam::123456789012:role/MyRole';
const OTHER_ROLE_ARN = 'arn:aws:iam::123456789012:role/OtherRole';
const CREDENTIALS = {
  accessKeyId: 'ASIA_EXAMPLE',
  secretAccessKey: 'example-secret',
  sessionToken: 'example-session-token',
};
const TOKEN_PARAMS = { subject: { type: 'app' as const } };

let connectorId = 0;
let connector: string;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubEnv('VERCEL_REGION', '');
  connector = `aws/test-${++connectorId}`;
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.mocked(getVercelOidcToken).mockReset().mockResolvedValue('oidc_token');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function tokenResponse(
  credentials = CREDENTIALS,
  expiresAt = Date.now() + 3_600_000
) {
  return Response.json({ token: JSON.stringify(credentials), expiresAt });
}

function requestBody(index = 0) {
  return JSON.parse(fetchMock.mock.calls[index][1].body as string);
}

it('is assignable to the AWS SDK credential and provider types', () => {
  expectTypeOf<ConnectAwsCredentials>().toMatchTypeOf<AwsCredentialIdentity>();
  expectTypeOf(
    connectAwsCredentialsProvider
  ).returns.toMatchTypeOf<AwsCredentialIdentityProvider>();
  expectTypeOf(
    getAwsCredentials
  ).returns.resolves.toMatchTypeOf<AwsCredentialIdentity>();
});

it('accepts only AWS params and standard Connect options', () => {
  expectTypeOf(getAwsCredentials).parameters.toEqualTypeOf<
    [string, ConnectAwsCredentialsParams?, ConnectOptions?]
  >();
  expectTypeOf(connectAwsCredentialsProvider).parameters.toEqualTypeOf<
    [string, ConnectAwsCredentialsParams?, ConnectOptions?]
  >();
  expectTypeOf<keyof ConnectAwsCredentialsParams>().toEqualTypeOf<'roleArn'>();
});

describe('getAwsCredentials', () => {
  it('parses credentials and defaults to an app subject and the default role', async () => {
    fetchMock.mockResolvedValue(tokenResponse());

    await expect(getAwsCredentials(connector)).resolves.toEqual(CREDENTIALS);

    expect(getVercelOidcToken).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      `https://api.vercel.com/v1/connect/token/${encodeURIComponent(connector)}`
    );
    expect(requestBody()).toEqual({ ...TOKEN_PARAMS, scopes: ['*'] });
  });

  it('shares getToken caching and keeps different roles separate', async () => {
    const otherCredentials = { ...CREDENTIALS, accessKeyId: 'ASIA_OTHER_ROLE' };
    fetchMock
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(tokenResponse(otherCredentials));

    await getToken(connector, { ...TOKEN_PARAMS, scopes: [ROLE_ARN] });
    await expect(
      getAwsCredentials(connector, { roleArn: ROLE_ARN })
    ).resolves.toEqual(CREDENTIALS);
    await expect(
      getAwsCredentials(connector, { roleArn: OTHER_ROLE_ARN })
    ).resolves.toEqual(otherCredentials);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('connectAwsCredentialsProvider', () => {
  it('resolves lazily and returns a Date expiration for AWS SDK refreshes', async () => {
    const expiresAt = Date.now() + 3_600_000;
    fetchMock.mockResolvedValue(tokenResponse(CREDENTIALS, expiresAt));

    const provider = connectAwsCredentialsProvider(connector, {
      roleArn: ROLE_ARN,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getVercelOidcToken).not.toHaveBeenCalled();

    await expect(provider()).resolves.toEqual({
      ...CREDENTIALS,
      expiration: new Date(expiresAt),
    });
    expect(requestBody()).toEqual({ ...TOKEN_PARAMS, scopes: [ROLE_ARN] });

    await provider();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refreshes cached credentials within the validity buffer', async () => {
    vi.useFakeTimers();
    const expiresAt = Date.now() + 3_600_000;
    const refreshedCredentials = {
      ...CREDENTIALS,
      accessKeyId: 'ASIA_REFRESHED',
    };
    fetchMock
      .mockResolvedValueOnce(tokenResponse(CREDENTIALS, expiresAt))
      .mockResolvedValueOnce(
        tokenResponse(refreshedCredentials, expiresAt + 3_600_000)
      );
    const provider = connectAwsCredentialsProvider(connector);

    await provider();
    vi.setSystemTime(expiresAt - 30_000);

    await expect(provider()).resolves.toEqual({
      ...refreshedCredentials,
      expiration: new Date(expiresAt + 3_600_000),
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe.each([
  ['getAwsCredentials', getAwsCredentials],
  [
    'connectAwsCredentialsProvider',
    (...args: Parameters<typeof connectAwsCredentialsProvider>) =>
      connectAwsCredentialsProvider(...args)(),
  ],
] as const)('%s', (_name, getCredentials) => {
  it('maps roleArn to app token scopes', async () => {
    fetchMock.mockResolvedValue(tokenResponse());
    const params = Object.freeze({
      roleArn: ROLE_ARN,
    });

    await getCredentials(connector, params);

    expect(requestBody()).toEqual({
      ...TOKEN_PARAMS,
      scopes: [ROLE_ARN],
    });
  });

  it('does not forward unrelated token parameters', async () => {
    fetchMock.mockResolvedValue(tokenResponse());
    const params = {
      roleArn: ROLE_ARN,
      subject: { type: 'user', id: 'user_123' },
      scopes: [OTHER_ROLE_ARN],
      resource: 's3://other-bucket/object',
      resources: ['s3://other-bucket/object'],
    };

    await getCredentials(connector, params);

    expect(requestBody()).toEqual({ ...TOKEN_PARAMS, scopes: [ROLE_ARN] });
  });

  it('forwards Connect options, including forceRefresh and regional routing', async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(
        tokenResponse({ ...CREDENTIALS, accessKeyId: 'ASIA_FRESH' })
      );

    await getCredentials(connector);
    await expect(
      getCredentials(connector, undefined, {
        forceRefresh: true,
        vercelToken: 'explicit_token',
        region: 'sfo1',
      })
    ).resolves.toMatchObject({ accessKeyId: 'ASIA_FRESH' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getVercelOidcToken).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[1][0]).toBe(
      `https://api-sfo1.vercel.com/v1/connect/token/${encodeURIComponent(connector)}`
    );
    expect(fetchMock.mock.calls[1][1].headers).toMatchObject({
      Authorization: 'Bearer explicit_token',
    });
  });

  it('propagates Connect errors', async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        {
          error: {
            code: 'forbidden',
            message: 'The requested role is not allowed.',
          },
        },
        { status: 403 }
      )
    );

    const result = getCredentials(connector);

    await expect(result).rejects.toBeInstanceOf(ConnectError);
    await expect(result).rejects.toMatchObject({
      code: 'forbidden',
      status: 403,
    });
  });

  it('rejects a token that is not JSON credentials', async () => {
    fetchMock.mockResolvedValue(
      Response.json({ token: 'not-json', expiresAt: Date.now() + 3_600_000 })
    );

    await expect(getCredentials(connector)).rejects.toBeInstanceOf(SyntaxError);
  });
});
