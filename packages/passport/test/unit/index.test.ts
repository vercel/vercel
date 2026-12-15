import { createHash } from 'node:crypto';
import { describe, expect, expectTypeOf, test, vi } from 'vitest';

vi.mock('jose', () => ({
  createRemoteJWKSet: vi.fn(() => 'jwks'),
  jwtVerify: vi.fn(async (token: string) => ({ payload: decodeToken(token) })),
}));

import { createRemoteJWKSet, jwtVerify } from 'jose';
import {
  getIdentity,
  PASSPORT_COOKIE_NAME,
  PASSPORT_HEADER_NAME,
  PassportIdentityError,
  requireIdentity,
  verifyIdentity,
  type PassportIdentityWithRequiredToken,
} from '../../src';

function createToken(payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `header.${encoded}.signature`;
}

function createChunkedCookieValues(
  token: string,
  chunkSize = 3500
): Map<string, string> {
  const checksum = createHash('sha256').update(token).digest('hex');
  const generation = checksum.slice(0, 32);
  const chunks = token.match(new RegExp(`.{1,${chunkSize}}`, 'g')) ?? [];
  const values = new Map<string, string>([
    [PASSPORT_COOKIE_NAME, `__vc_chunked_v1:${chunks.length}:${checksum}`],
  ]);

  chunks.forEach((chunk, index) => {
    values.set(`${PASSPORT_COOKIE_NAME}.${index + 1}.${generation}`, chunk);
  });

  return values;
}

function toCookieHeader(values: Map<string, string>): string {
  return [...values].map(([name, value]) => `${name}=${value}`).join('; ');
}

function decodeToken(token: string): Record<string, unknown> {
  const [, encoded] = token.split('.');
  if (!encoded) {
    throw new Error('missing payload');
  }
  return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
}

const payload = {
  aud: 'https://vercel.com/team-slug/my-project/production',
  connector_id: 'scl_123',
  email: 'user@example.com',
  environment: 'production',
  external_iss: 'https://example.okta.com/oauth2/default',
  external_sub: 'user_123',
  iss: 'https://passport.vercel.com/team-slug',
  name: 'Example User',
  owner: 'team-slug',
  owner_id: 'team_123',
  project: 'my-project',
  project_id: 'prj_123',
  scope: 'owner:team-slug:connector:scl_123:principal:user_123',
  sub: 'owner:team-slug:connector:scl_123:principal:user_123',
  typ: 'passport',
};

const realisticPayload = {
  ...payload,
  aud: 'owner:team_example:project:prj_example:environment:production',
  connector_id: 'scl_example',
  email: 'person@example.com',
  email_verified: true,
  exp: 1_700_043_200,
  external_iss: 'https://idp.example.com',
  external_sub: '00u_example_user',
  iat: 1_700_000_000,
  iss: 'https://passport.vercel.com/example-team',
  name: 'Example Person',
  nbf: 1_700_000_000,
  owner: 'example-team',
  owner_id: 'team_example',
  plan: 'enterprise',
  project: 'example-project',
  project_id: 'prj_example',
  scope: 'owner:team_example:project:prj_example:host:example.vercel.app',
  sid: 'oauth_example-session',
  sub: 'owner:team_example:connector:scl_example:principal:00u_example_user',
};

const SYMBOL_FOR_REQ_CONTEXT = Symbol.for('@vercel/request-context');
const verifyOptions = { environment: 'production', projectId: 'prj_123' };
const realisticVerifyOptions = {
  environment: 'production',
  projectId: 'prj_example',
};

describe('getIdentity', () => {
  test('reads Passport identity from Vercel request context', async () => {
    const token = createToken(payload);
    const previousContext = (globalThis as Record<symbol, unknown>)[
      SYMBOL_FOR_REQ_CONTEXT
    ];

    (globalThis as Record<symbol, unknown>)[SYMBOL_FOR_REQ_CONTEXT] = {
      get: () => ({ headers: { [PASSPORT_HEADER_NAME]: token } }),
    };

    try {
      const identity = await getIdentity(undefined, { verifyOptions });
      expect(identity?.tokenSource).toBe('header');
      expect(identity?.externalSubject).toBe('user_123');
      expect(createRemoteJWKSet).toHaveBeenCalledWith(
        new URL('https://oidc.vercel.com/.well-known/jwks')
      );
      expect(jwtVerify).toHaveBeenCalledWith(
        token,
        'jwks',
        expect.objectContaining({ algorithms: ['RS256'] })
      );
    } finally {
      if (previousContext === undefined) {
        delete (globalThis as Record<symbol, unknown>)[SYMBOL_FOR_REQ_CONTEXT];
      } else {
        (globalThis as Record<symbol, unknown>)[SYMBOL_FOR_REQ_CONTEXT] =
          previousContext;
      }
    }
  });

  test('reads Passport cookie from Vercel request context', async () => {
    const token = createToken(payload);
    const previousContext = (globalThis as Record<symbol, unknown>)[
      SYMBOL_FOR_REQ_CONTEXT
    ];

    (globalThis as Record<symbol, unknown>)[SYMBOL_FOR_REQ_CONTEXT] = {
      get: () => ({
        headers: {
          cookie: `other=value; ${PASSPORT_COOKIE_NAME}=${token}`,
        },
      }),
    };

    try {
      const identity = await getIdentity(undefined, { verifyOptions });
      expect(identity?.tokenSource).toBe('cookie');
      expect(identity?.externalSubject).toBe('user_123');
      expect(identity?.verified).toBe(true);
    } finally {
      if (previousContext === undefined) {
        delete (globalThis as Record<symbol, unknown>)[SYMBOL_FOR_REQ_CONTEXT];
      } else {
        (globalThis as Record<symbol, unknown>)[SYMBOL_FOR_REQ_CONTEXT] =
          previousContext;
      }
    }
  });

  test('reads Passport identity from the trusted header', async () => {
    const token = createToken(payload);
    const identity = await getIdentity(
      new Headers({ [PASSPORT_HEADER_NAME]: token }),
      { verifyOptions }
    );

    expect(identity).toMatchObject({
      connectorId: 'scl_123',
      environment: 'production',
      email: 'user@example.com',
      externalIssuer: 'https://example.okta.com/oauth2/default',
      externalSubject: 'user_123',
      name: 'Example User',
      owner: { id: 'team_123', slug: 'team-slug' },
      project: { id: 'prj_123', name: 'my-project' },
      subject: payload.sub,
      token,
      tokenSource: 'header',
      verified: true,
    });
  });

  test('falls back to an explicitly provided Passport cookie', async () => {
    const token = createToken(payload);
    const identity = await getIdentity(
      {
        cookieHeader: `${PASSPORT_COOKIE_NAME}=${token}`,
      },
      { verifyOptions }
    );

    expect(identity?.tokenSource).toBe('cookie');
    expect(identity?.externalSubject).toBe('user_123');
    expect(identity?.verified).toBe(true);
  });

  test('reassembles a chunked Passport cookie', async () => {
    const token = createToken({
      ...payload,
      groups: ['admin', 'developer', 'support'],
      padding: 'x'.repeat(4000),
    });
    const identity = await getIdentity(
      { cookieHeader: toCookieHeader(createChunkedCookieValues(token)) },
      { verifyOptions }
    );

    expect(identity).toMatchObject({
      externalSubject: 'user_123',
      token,
      tokenSource: 'cookie',
      verified: true,
    });
  });

  test('does not depend on the Proxy writer chunk size', async () => {
    const token = createToken({ ...payload, padding: 'x'.repeat(8000) });
    const identity = await getIdentity(
      {
        cookieHeader: toCookieHeader(
          createChunkedCookieValues(token, token.length)
        ),
      },
      { verifyOptions }
    );

    expect(identity).toMatchObject({ token, verified: true });
  });

  test('allows the Proxy writer chunk count to grow independently', async () => {
    const token = createToken({ ...payload, padding: 'x'.repeat(12_000) });
    const values = createChunkedCookieValues(
      token,
      Math.ceil(token.length / 11)
    );
    expect(values.get(PASSPORT_COOKIE_NAME)).toContain('__vc_chunked_v1:11:');

    const identity = await getIdentity(
      { cookieHeader: toCookieHeader(values) },
      { verifyOptions }
    );

    expect(identity).toMatchObject({ token, verified: true });
  });

  test('rejects a chunked Passport cookie with a missing chunk', async () => {
    const token = createToken({ ...payload, padding: 'x'.repeat(4000) });
    const values = createChunkedCookieValues(token);
    const chunkName = [...values.keys()].find(name =>
      name.startsWith(`${PASSPORT_COOKIE_NAME}.2.`)
    );
    expect(chunkName).toBeDefined();
    values.delete(chunkName!);

    await expect(
      getIdentity({ cookieHeader: toCookieHeader(values) }, { verifyOptions })
    ).rejects.toThrow(
      new PassportIdentityError(
        'Passport session cookie is missing chunk 2 of 2.'
      )
    );
  });

  test('rejects a chunked Passport cookie manifest above the chunk limit', async () => {
    await expect(
      getIdentity(
        {
          cookieHeader: `${PASSPORT_COOKIE_NAME}=__vc_chunked_v1:101:${'a'.repeat(64)}`,
        },
        { verifyOptions }
      )
    ).rejects.toThrow(
      new PassportIdentityError('Passport session cookie manifest is invalid.')
    );
  });

  test('rejects a chunked Passport cookie with a checksum mismatch', async () => {
    const token = createToken({ ...payload, padding: 'x'.repeat(4000) });
    const values = createChunkedCookieValues(token);
    const chunkName = [...values.keys()].find(name =>
      name.startsWith(`${PASSPORT_COOKIE_NAME}.1.`)
    );
    expect(chunkName).toBeDefined();
    const chunk = values.get(chunkName!)!;
    values.set(chunkName!, `${chunk[0] === 'x' ? 'y' : 'x'}${chunk.slice(1)}`);

    await expect(
      getIdentity({ cookieHeader: toCookieHeader(values) }, { verifyOptions })
    ).rejects.toThrow(
      new PassportIdentityError(
        'Passport session cookie checksum does not match its chunks.'
      )
    );
  });

  test('prefers the trusted header over a malformed chunked cookie', async () => {
    const token = createToken(payload);
    const identity = await getIdentity(
      {
        headers: {
          cookie: `${PASSPORT_COOKIE_NAME}=__vc_chunked_v1:invalid`,
          [PASSPORT_HEADER_NAME]: token,
        },
      },
      { verifyOptions }
    );

    expect(identity).toMatchObject({
      token,
      tokenSource: 'header',
      verified: true,
    });
  });

  test('falls back to a Passport cookie from explicit headers', async () => {
    const token = createToken(payload);
    const identity = await getIdentity(
      new Headers({
        cookie: `other=value; ${PASSPORT_COOKIE_NAME}=${token}`,
      }),
      { verifyOptions }
    );

    expect(identity?.tokenSource).toBe('cookie');
    expect(identity?.externalSubject).toBe('user_123');
    expect(identity?.verified).toBe(true);
  });

  test('prefers the header over an explicitly provided cookie', async () => {
    const headerToken = createToken(payload);
    const cookieToken = createToken({
      ...payload,
      external_sub: 'cookie-user',
      scope: 'owner:team-slug:connector:scl_123:principal:cookie-user',
      sub: 'owner:team-slug:connector:scl_123:principal:cookie-user',
    });
    const identity = await getIdentity(
      {
        cookieHeader: `${PASSPORT_COOKIE_NAME}=${cookieToken}`,
        headers: { [PASSPORT_HEADER_NAME]: headerToken },
      },
      { verifyOptions }
    );

    expect(identity?.tokenSource).toBe('header');
    expect(identity?.externalSubject).toBe('user_123');
  });

  test('accepts owner-id-based subject and deployment-scoped scope', async () => {
    const actualPassportPayload = {
      ...payload,
      aud: 'owner:team_123:project:prj_123:environment:production',
      scope: 'owner:team_123:project:prj_123:deployment:dpl_123',
      sub: 'owner:team_123:connector:scl_123:principal:user_123',
    };
    const token = createToken(actualPassportPayload);
    const identity = await getIdentity(
      new Headers({ [PASSPORT_HEADER_NAME]: token }),
      { verifyOptions }
    );

    expect(identity).toMatchObject({
      externalSubject: 'user_123',
      owner: { id: 'team_123', slug: 'team-slug' },
      subject: 'owner:team_123:connector:scl_123:principal:user_123',
      verified: true,
    });
  });

  test('reads a realistic Passport identity payload', async () => {
    const token = createToken(realisticPayload);
    const identity = await getIdentity(
      new Headers({ [PASSPORT_HEADER_NAME]: token }),
      { verifyOptions: realisticVerifyOptions }
    );

    expect(identity).toMatchObject({
      externalSubject: '00u_example_user',
      owner: { id: 'team_example', slug: 'example-team' },
      payload: {
        aud: 'owner:team_example:project:prj_example:environment:production',
        email_verified: true,
        exp: 1_700_043_200,
        iat: 1_700_000_000,
        nbf: 1_700_000_000,
        plan: 'enterprise',
        scope: 'owner:team_example:project:prj_example:host:example.vercel.app',
        sid: 'oauth_example-session',
      },
      project: { id: 'prj_example', name: 'example-project' },
      verified: true,
    });
  });

  test('rejects Vercel OIDC issuer tokens', async () => {
    const token = createToken({
      ...payload,
      iss: 'https://oidc.vercel.com/team-slug',
    });

    await expect(getIdentity({ token }, { verify: false })).rejects.toThrow(
      'Expected Passport token iss claim to be "https://passport.vercel.com" scoped to an owner.'
    );
  });

  test('rejects non-Passport-shaped tokens', async () => {
    const token = createToken({
      ...payload,
      sub: 'owner:team-slug:project:my-project',
      typ: 'vercel-oidc',
    });

    await expect(getIdentity({ token }, { verify: false })).rejects.toThrow(
      'Passport identity token is missing typ="passport".'
    );
  });

  test('verifies a { token } input by default on Vercel', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_ENV', 'production');
    const token = createToken(payload);

    try {
      await expect(
        getIdentity({ token }, { verifyOptions })
      ).resolves.toMatchObject({ token, tokenSource: 'local', verified: true });
      expect(jwtVerify).toHaveBeenCalledWith(
        token,
        'jwks',
        expect.objectContaining({ algorithms: ['RS256'] })
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('rejects a forged { token } input on Vercel', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_ENV', 'production');
    const forged = createToken({
      ...payload,
      external_sub: 'attacker',
      scope: 'owner:team-slug:connector:scl_123:principal:attacker',
      sub: 'owner:team-slug:connector:scl_123:principal:attacker',
    });
    vi.mocked(jwtVerify).mockRejectedValueOnce(
      new Error('signature verification failed')
    );
    vi.mocked(jwtVerify).mockRejectedValueOnce(
      new Error('signature verification failed')
    );

    try {
      await expect(
        getIdentity({ token: forged }, { development: false })
      ).rejects.toThrow('signature verification failed');
      await expect(
        requireIdentity({ token: forged }, { development: false })
      ).rejects.toThrow('signature verification failed');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('decodes a { token } input without verifying in local development', async () => {
    const token = createToken(payload);
    vi.mocked(jwtVerify).mockClear();

    await expect(getIdentity({ token })).resolves.toMatchObject({
      token,
      tokenSource: 'local',
      verified: false,
    });
    expect(jwtVerify).not.toHaveBeenCalled();
  });

  test.each([
    'forged',
    '',
  ])('reads a header record with a token header as headers: %j', async forged => {
    const token = createToken(payload);
    const headers = {
      host: 'my-project.vercel.app',
      [PASSPORT_HEADER_NAME]: token,
      token: forged,
    };

    await expect(
      getIdentity(headers, { development: false, verifyOptions })
    ).resolves.toMatchObject({ token, tokenSource: 'header', verified: true });
    await expect(
      requireIdentity(headers, { development: false, verifyOptions })
    ).resolves.toMatchObject({ token, tokenSource: 'header' });
  });

  test('ignores a token header on a header record without a Passport token', async () => {
    const headers = {
      host: 'my-project.vercel.app',
      token: createToken(payload),
    };

    await expect(
      getIdentity(headers, { development: false })
    ).resolves.toBeNull();
  });

  test('ignores the environment token on Vercel outside development', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('VERCEL_PASSPORT_TOKEN', createToken(payload));

    try {
      await expect(getIdentity()).resolves.toBeNull();
      await expect(requireIdentity()).rejects.toThrow(
        new PassportIdentityError('Passport identity token was not found.')
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('decodes the environment token without verifying by default', async () => {
    const token = createToken(payload);
    vi.stubEnv('VERCEL_PASSPORT_TOKEN', token);
    vi.mocked(jwtVerify).mockClear();

    try {
      await expect(getIdentity()).resolves.toMatchObject({
        token,
        tokenSource: 'local',
        verified: false,
      });
      expect(jwtVerify).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('uses explicit local identity when no request identity exists', async () => {
    const identity = await getIdentity(undefined, { localIdentity: payload });

    expect(identity).toMatchObject({
      externalSubject: 'user_123',
      token: null,
      tokenSource: 'local',
      verified: false,
    });
  });

  test('uses local identity from the environment', async () => {
    vi.stubEnv('VERCEL_PASSPORT_IDENTITY', JSON.stringify(payload));

    const identity = await getIdentity();

    expect(identity?.tokenSource).toBe('local');
    expect(identity?.externalSubject).toBe('user_123');

    vi.unstubAllEnvs();
  });

  test('synthesizes a development identity by default outside Vercel', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const identity = await getIdentity();

    expect(identity).toMatchObject({
      connectorId: 'local',
      environment: 'development',
      externalSubject: 'test-user',
      owner: { id: undefined, slug: 'local' },
      project: { id: undefined, name: 'local' },
      subject: 'owner:local:connector:local:principal:test-user',
      token: null,
      tokenSource: 'local',
      verified: false,
    });
    expect(identity?.payload).toMatchObject({
      aud: 'https://vercel.com/local/local/development',
      email: 'test-user@passport.local',
      iss: 'https://passport.vercel.com/local',
      name: 'Test User',
    });
    expect(warn).toHaveBeenCalledWith(
      '[@vercel/passport] Using a local development Passport identity. Set VERCEL_PASSPORT_DEV=0 or pass { development: false } to disable this behavior.'
    );

    warn.mockRestore();
  });

  test('synthesizes a development identity from environment variables', async () => {
    vi.stubEnv('VERCEL_PASSPORT_DEV', '1');
    vi.stubEnv('VERCEL_PASSPORT_DEV_OWNER', 'acme');
    vi.stubEnv('VERCEL_PASSPORT_DEV_OWNER_ID', 'team_acme');
    vi.stubEnv('VERCEL_PASSPORT_DEV_CONNECTOR_ID', 'scl_dev');
    vi.stubEnv('VERCEL_PASSPORT_DEV_EXTERNAL_ISS', 'https://idp.example.com');
    vi.stubEnv('VERCEL_PASSPORT_DEV_EXTERNAL_SUB', 'user_dev');
    vi.stubEnv('VERCEL_PASSPORT_DEV_PROJECT', 'demo');
    vi.stubEnv('VERCEL_PASSPORT_DEV_PROJECT_ID', 'prj_demo');

    const identity = await getIdentity();

    expect(identity).toMatchObject({
      connectorId: 'scl_dev',
      externalIssuer: 'https://idp.example.com',
      externalSubject: 'user_dev',
      owner: { id: 'team_acme', slug: 'acme' },
      project: { id: 'prj_demo', name: 'demo' },
      subject: 'owner:acme:connector:scl_dev:principal:user_dev',
      tokenSource: 'local',
      verified: false,
    });

    vi.unstubAllEnvs();
  });

  test('does not synthesize a development identity on Vercel production', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('VERCEL_PASSPORT_DEV', '1');

    await expect(getIdentity()).resolves.toBeNull();

    vi.unstubAllEnvs();
  });

  test('does not synthesize a development identity in a production runtime', async () => {
    vi.stubEnv('NODE_ENV', 'production');

    try {
      await expect(getIdentity()).resolves.toBeNull();
      await expect(
        getIdentity(undefined, { development: true })
      ).resolves.toBeNull();

      vi.stubEnv('VERCEL_PASSPORT_DEV', '1');
      await expect(getIdentity()).resolves.toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('returns null when development identity is disabled', async () => {
    expect(await getIdentity(undefined, { development: false })).toBeNull();
  });
});

describe('requireIdentity', () => {
  test('returns a token-bearing identity using the supplied input and options', async () => {
    const token = createToken(payload);
    const identity = await requireIdentity(
      new Headers({ [PASSPORT_HEADER_NAME]: token }),
      { verifyOptions }
    );

    expect(identity).toMatchObject({
      externalSubject: 'user_123',
      token,
      tokenSource: 'header',
      verified: true,
    });
    expectTypeOf(identity).toEqualTypeOf<PassportIdentityWithRequiredToken>();
    expectTypeOf(identity.token).toEqualTypeOf<string>();
  });

  test('supports the default identity lookup without arguments', async () => {
    const token = createToken(payload);
    vi.stubEnv('VERCEL_PASSPORT_TOKEN', token);

    try {
      await expect(requireIdentity()).resolves.toMatchObject({ token });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test.each([
    undefined,
    { token: '' },
  ])('rejects a missing or empty token: %j', async input => {
    await expect(
      requireIdentity(input, { development: false })
    ).rejects.toThrow(
      new PassportIdentityError('Passport identity token was not found.')
    );
  });

  test('rejects a development identity without a token', async () => {
    await expect(
      requireIdentity(undefined, { localIdentity: payload })
    ).rejects.toThrow(
      new PassportIdentityError('Passport identity token was not found.')
    );
  });

  test('preserves token verification options and errors from getIdentity', async () => {
    const token = createToken(payload);

    await expect(
      requireIdentity({ token }, { allowUnverified: false, verify: false })
    ).rejects.toThrow(
      new PassportIdentityError(
        'Passport identity token verification is disabled and unverified tokens are not allowed.'
      )
    );
  });
});

describe('verifyIdentity', () => {
  test('verifies an explicit Passport token', async () => {
    const token = createToken(payload);
    const identity = await verifyIdentity(token, verifyOptions);

    expectTypeOf(identity).toEqualTypeOf<PassportIdentityWithRequiredToken>();
    expect(identity).toMatchObject({
      externalSubject: 'user_123',
      subject: payload.sub,
      token,
      tokenSource: 'local',
      verified: true,
    });
    expect(jwtVerify).toHaveBeenCalledWith(
      token,
      'jwks',
      expect.objectContaining({ algorithms: ['RS256'] })
    );
  });

  test('verifies a realistic Passport token payload', async () => {
    const token = createToken(realisticPayload);
    const identity = await verifyIdentity(token, realisticVerifyOptions);

    expect(identity).toMatchObject({
      externalSubject: '00u_example_user',
      owner: { id: 'team_example', slug: 'example-team' },
      payload: {
        aud: 'owner:team_example:project:prj_example:environment:production',
        email_verified: true,
        exp: 1_700_043_200,
        iat: 1_700_000_000,
        nbf: 1_700_000_000,
        plan: 'enterprise',
        scope: 'owner:team_example:project:prj_example:host:example.vercel.app',
        sid: 'oauth_example-session',
      },
      project: { id: 'prj_example', name: 'example-project' },
      verified: true,
    });
  });

  test('verifies a Passport token from the authorization header', async () => {
    const token = createToken(payload);
    const identity = await verifyIdentity(
      new Headers({ authorization: `Bearer ${token}` }),
      verifyOptions
    );

    expect(identity).toMatchObject({
      externalSubject: 'user_123',
      subject: payload.sub,
      token,
      tokenSource: 'header',
      verified: true,
    });
  });

  test('verifies a Passport token from a request-like Passport header', async () => {
    const token = createToken(payload);
    const identity = await verifyIdentity(
      new Request('https://api.example.com', {
        headers: { [PASSPORT_HEADER_NAME]: token },
      }),
      verifyOptions
    );

    expect(identity).toMatchObject({
      externalSubject: 'user_123',
      token,
      tokenSource: 'header',
      verified: true,
    });
  });

  test('verifies a Passport token from an explicit cookie', async () => {
    const token = createToken(payload);
    const identity = await verifyIdentity(
      {
        cookies: {
          get: name =>
            name === PASSPORT_COOKIE_NAME ? { value: token } : undefined,
        },
      },
      verifyOptions
    );

    expect(identity).toMatchObject({
      externalSubject: 'user_123',
      token,
      tokenSource: 'cookie',
      verified: true,
    });
  });

  test('verifies a chunked Passport token from an explicit cookie store', async () => {
    const token = createToken({ ...payload, padding: 'x'.repeat(4000) });
    const values = createChunkedCookieValues(token);
    const identity = await verifyIdentity(
      {
        cookies: {
          get: name => {
            const value = values.get(name);
            return value === undefined ? undefined : { value };
          },
        },
      },
      verifyOptions
    );

    expect(identity).toMatchObject({
      externalSubject: 'user_123',
      token,
      tokenSource: 'cookie',
      verified: true,
    });
  });

  test('supports wildcard project and environment verification with an owner', async () => {
    const token = createToken(payload);
    const identity = await verifyIdentity(token, {
      environment: '*',
      ownerId: 'team_123',
      projectId: '*',
    });

    expect(identity.verified).toBe(true);
  });

  test('requires an owner or audience for wildcard project verification', async () => {
    const token = createToken(payload);

    await expect(
      verifyIdentity(token, {
        environment: '*',
        projectId: '*',
      })
    ).rejects.toThrow(
      "Expected ownerId or audience to be provided when projectId is '*'."
    );
  });

  test('rejects tokens from a different project', async () => {
    const token = createToken(payload);

    await expect(
      verifyIdentity(token, {
        ...verifyOptions,
        projectId: 'prj_other',
      })
    ).rejects.toThrow(
      'Expected Passport token project_id claim to be "prj_other".'
    );
  });

  test('rejects tokens from a different environment', async () => {
    const token = createToken(payload);

    await expect(
      verifyIdentity(token, {
        ...verifyOptions,
        environment: 'preview',
      })
    ).rejects.toThrow(
      'Expected Passport token environment claim to be "preview".'
    );
  });

  test('rejects tokens from a different owner', async () => {
    const token = createToken(payload);

    await expect(
      verifyIdentity(token, {
        ...verifyOptions,
        ownerId: 'team_other',
      })
    ).rejects.toThrow(
      'Expected Passport token owner_id claim to be "team_other".'
    );
  });

  test('rejects non-Passport-shaped verified tokens', async () => {
    const token = createToken({
      ...payload,
      typ: 'vercel-oidc',
    });

    await expect(verifyIdentity(token, verifyOptions)).rejects.toThrow(
      'Passport identity token is missing typ="passport".'
    );
  });

  test('rejects verified tokens from a non-Passport issuer', async () => {
    const token = createToken({
      ...payload,
      iss: 'https://oidc.vercel.com/team-slug',
    });

    await expect(verifyIdentity(token, verifyOptions)).rejects.toThrow(
      'Expected Passport token iss claim to be "https://passport.vercel.com" scoped to an owner.'
    );
  });

  test('rejects malformed authorization headers', async () => {
    const token = createToken(payload);

    await expect(
      verifyIdentity(
        new Headers({ authorization: `Basic ${token}` }),
        verifyOptions
      )
    ).rejects.toThrow('Passport identity token was not found.');
  });

  test('propagates token verification failures', async () => {
    const token = createToken(payload);
    vi.mocked(jwtVerify).mockRejectedValueOnce(
      new Error('signature verification failed')
    );

    await expect(verifyIdentity(token, verifyOptions)).rejects.toThrow(
      'signature verification failed'
    );
  });

  test('throws when no Passport token is provided', async () => {
    await expect(verifyIdentity(new Headers(), verifyOptions)).rejects.toThrow(
      'Passport identity token was not found.'
    );
  });
});
