import { describe, expect, it } from 'vitest';
import { scrubSecretText, scrubSecretValues } from '../src/secrets';

const leaks: Record<string, [string, string]> = {
  'an Anthropic key in a message': [
    'request failed for sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    'AbCdEfGhIjKlMnOpQrStUvWxYz',
  ],
  'an OpenAI project key': [
    'using sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    'AbCdEfGhIjKlMnOp',
  ],
  'a GitHub token': ['ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', 'AbCdEfGh'],
  'a fine-grained GitHub token': [
    'github_pat_11ABCDEFG0123456789_abcdefghijklmnop',
    'ABCDEFG0123',
  ],
  // Assembled, so the fixture doesn't read as a real token to secret scanners.
  'a Slack token': [`${'xox'}b-1234567890-abcdefghijklmn`, '1234567890-abc'],
  'an AI Gateway key': ['key vck_abcdefghijklmnop rejected', 'abcdefghij'],
  'an AI Gateway Local token': [
    'x-api-key vgl_codex_Q2xhdWRlQ29kZVRva2VuRm9yVGVzdHMx sent',
    'Q2xhdWRlQ29kZVRva2Vu',
  ],
  'an unquoted shell export': [
    'line: export ANTHROPIC_AUTH_TOKEN=sk-ant-secretvalue123456',
    'secretvalue',
  ],
  'a single-quoted export': [
    "export ANTHROPIC_AUTH_TOKEN='a-quoted-secret-value-1234'",
    'quoted-secret',
  ],
  'a double-quoted export': [
    'export OPENAI_API_KEY="a-double-quoted-value-123"',
    'double-quoted',
  ],
  'a fish export': [
    "set -gx MY_SERVICE_TOKEN 'fish-secret-value-123456'",
    'fish-secret',
  ],
  'a JSON field in a message': [
    'bad file {"apiKey": "sk-or-v1-secretvalue123456"}',
    'secretvalue',
  ],
  'a short JSON field': ['{"apiKey":"abcdefghij"}', 'abcdefghij'],
  'Authorization Basic': [
    'Authorization: Basic dXNlcjpzdXBlcnNlY3JldHBhc3N3b3Jk',
    'dXNlcjpzdXBl',
  ],
  'an x-api-key header': [
    'x-api-key: plain-header-secret-1234',
    'plain-header',
  ],
  'a Cookie header': ['Cookie: session=abc123def456; theme=dark', 'abc123def'],
  'a bare Bearer token': ['sent Bearer abcdefgh12345678', 'abcdefgh1234'],
  'a password field': ['{"password":"hunter2-but-longer-123"}', 'hunter2'],
  'a lowercase secret assignment': [
    'client_secret=abcdefghijklmnopqrstuvwxyz',
    'abcdefghijklmnop',
  ],
  'a bare JWT': [
    'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'eyJzdWIi',
  ],
  'URL credentials': [
    'https://user:s3cretP4ss@proxy.example.com:8080',
    's3cretP4ss',
  ],
  'a token flag': ['ran tool --verbose --token flagsecret99', 'flagsecret'],
  'a YAML line': ['model: gpt\npassword: correct horse battery\n', 'horse'],
  'a TOML assignment': ['api_key = "toml-secret-value-xyz"', 'toml-secret'],
  'a value that only starts with $': ['password="$uperSecret99"', 'uperSecret'],
  'a bcrypt hash': ['DB_PASSWORD=$2b$10$N9qo8uLOickgx2ZMRZoMye', 'N9qo8u'],
  'a double-quoted flag': ['run --token "quoted flag secret"', 'flag secret'],
  'a single-quoted flag': ["run --password='abc123xyz'", 'abc123'],
  'a YAML value with a comment': [
    'password: hunter22 # production',
    'hunter22',
  ],
  'a YAML value with a #': ['password: abc#defghij', 'defghij'],
  'URL credentials with no username': [
    'redis://:supersecretpass@cache:6379',
    'supersecret',
  ],
  'a passphrase field': ['passphrase=correct-horse-battery', 'horse'],
  'a YAML value with a no-break space': [
    'password: abc\u00a0defghij',
    'defghij',
  ],
  'an unquoted fish export': [
    'set -gx MY_SERVICE_TOKEN fish-secret-value-123456',
    'fish-secret',
  ],
  'an X-Auth-Key header': [
    "curl -H 'X-Auth-Key: plain-header-secret-1234'",
    'plain',
  ],
  'an x-*-key header': [
    "curl -H 'x-functions-key: plain-header-secret-1234'",
    'plain',
  ],
};

const envReference = `\${env:${'AI_GATEWAY_API_KEY'}}`;
const lookup =
  "/usr/bin/security find-generic-password -s 'Vercel AI Gateway' -a 'vercel-ai-gateway' -w 2>/dev/null";

const body = 'a1B2c3D4e5F6g7H8i9J0k1L2';
const prefixed: Record<string, string> = {
  'a Stripe live key': `sk_${'live'}_${body}`,
  'a Stripe restricted key': `rk_${'live'}_${body}`,
  'a Google API key': `AI${'za'}Sy${body}${body}`,
  'a Groq key': `gsk${'_'}${body}`,
  'an xAI key': `xai${'-'}${body}`,
  'a Hugging Face token': `hf${'_'}${body}`,
  'an npm token': `npm${'_'}${body}`,
  'a GitLab token': `glpat${'-'}${body}`,
  'a Slack app token': `xapp${'-'}1-A0123-${body}`,
  'a Slack OAuth token': `xox${'a'}-${body}`,
  'a Slack session token': `xox${'s'}-${body}`,
  'a Google OAuth token': `ya29${'.'}${body}`,
};

describe('scrubSecretText', () => {
  for (const [name, [text, secret]] of Object.entries(leaks)) {
    it(`masks ${name}`, () => {
      const out = scrubSecretText(text);
      expect(out).not.toContain(secret);
      expect(out).toContain('••••');
    });
  }

  it('keeps the last four characters only of values 20 or more long', () => {
    expect(scrubSecretText('{"apiKey":"abcdefghij"}')).toBe(
      '{"apiKey":"••••"}'
    );
    expect(scrubSecretText('vck_abcdefghijklmnop1234')).toBe('••••1234');
  });

  for (const [name, token] of Object.entries(prefixed)) {
    it(`masks ${name}`, () => {
      expect(scrubSecretText(`failed with ${token} here`)).toBe(
        `failed with ••••${token.slice(-4)} here`
      );
    });
  }

  it('masks the secrets it is given, wherever they appear', () => {
    expect(
      scrubSecretText('host said hunter22 twice: hunter22', ['hunter22'])
    ).toBe('host said •••• twice: ••••');
  });

  it('masks the rest of a credential value around a secret it was given', () => {
    expect(
      scrubSecretText('token=abcdef-hunter22-ghijklmnopqrstu', ['hunter22'])
    ).toBe('token=••••rstu');
  });

  it('gives the same output when run again', () => {
    const texts = [
      ...Object.values(leaks).map(([text]) => text),
      ...Object.values(prefixed),
      'token=abcdef-hunter22-ghijklmnopqrstu',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz',
      'postgres://app:a-very-long-database-password@db:5432/app',
    ];
    for (const text of texts) {
      const once = scrubSecretText(text, ['hunter22']);
      expect(scrubSecretText(once, ['hunter22']), text).toBe(once);
    }
  });

  it('keeps YAML comments and leaves ordinary YAML values readable', () => {
    expect(
      scrubSecretText(
        'password: hunter22 # production\nsecret: abc#defghij\nmodel: gpt-5 # default\n'
      )
    ).toBe(
      'password: •••• # production\nsecret: ••••\nmodel: gpt-5 # default\n'
    );
  });

  it('leaves ordinary flags readable, quoted or not', () => {
    const text =
      'run --verbose "keep me" --max-tokens 4096 --keychain-service \'Vercel AI Gateway\'';
    expect(scrubSecretText(text)).toBe(text);
  });

  it('leaves variable references, Keychain lookups and ordinary text readable', () => {
    const text = [
      `export AI_GATEWAY_API_KEY="$(/usr/bin/security find-generic-password -s 'Vercel AI Gateway' -a 'vercel-ai-gateway' -w 2>/dev/null)"`,
      'export OPENAI_API_KEY="$_VERCEL_AI_GATEWAY_KEY"',
      'set -gx ANTHROPIC_API_KEY $_VERCEL_AI_GATEWAY_KEY',
      `[ -n "\${_VERCEL_AI_GATEWAY_KEY-}" ] && [ -z "\${TMUX-}" ] || export _VERCEL_AI_GATEWAY_KEY="$(${lookup})"`,
      `test -n "$_VERCEL_AI_GATEWAY_KEY"; and not set -q TMUX; or set -gx _VERCEL_AI_GATEWAY_KEY (${lookup})`,
      `set -gx ANTHROPIC_API_KEY (${lookup})`,
      'x-keychain-service: vercel-ai-gateway',
      'redis://cache:6379/0 and http://localhost:3000/v1',
      'OPENAI_API_KEY=$AI_GATEWAY_API_KEY',
      `{"apiKey": "${envReference}"}`,
      'Wrote /home/me/.codex/config.toml (sha256 3f2a9c) for Codex',
      'useKeychain=true',
      'keychainService=vercel-ai-gateway',
      'PWD=/home/me/project',
    ].join('\n');
    expect(scrubSecretText(text)).toBe(text);
  });
});

const credentialNames = [
  'OPENAI_API_KEY',
  'apiKey',
  'APIKey',
  'x-api-key',
  'AWS_SECRET_ACCESS_KEY',
  'privateKey',
  'key',
  'apikey',
  'api_key',
  'GITHUB_TOKEN_2',
  'client.secret',
  'credential',
  'credentials',
  'passwd',
  'DB_PWD',
  'pwd',
  'pass',
  'passphrase',
  'auth',
  'authorization',
  'cookie',
  'secrets',
  'passwords',
  'SECRET_KEY_BASE',
  'secretsPath',
  'tokenFile',
  'passwordFile',
  'credentialHelper',
  'ssh_key',
  'gatewayKey',
  'sessionKey',
  'authKey',
  'GEMINI_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  '_VERCEL_AI_GATEWAY_KEY',
  'x-functions-key',
];

const ordinaryNames = [
  'keychainService',
  'primaryKey',
  'monkey',
  'keyboard',
  'gatewayKeys',
  'keyFingerprint',
  'keyLast4',
  'tokenizer',
  'maxTokens',
  'tokens',
  'bypass',
  'authMethod',
  'authType',
  'apiKeyHelper',
  'envKey',
  'KEYCHAIN_SERVICE',
  'MAX_TOKENS',
  'GATEWAY_KEYS',
  'x-request-id',
  'PWD',
];

describe('credential names', () => {
  it('mask values by their words', () => {
    for (const name of credentialNames) {
      expect(scrubSecretValues({ [name]: 'plain-value-abc' }), name).toEqual({
        [name]: '••••',
      });
      expect(scrubSecretText(`${name}=plain-value-abc`), name).toBe(
        `${name}=••••`
      );
      expect(scrubSecretText(`${name}: plain-value-abc`), name).toBe(
        `${name}: ••••`
      );
      expect(scrubSecretText(`"${name}": "plain-value-abc"`), name).toBe(
        `"${name}": "••••"`
      );
    }
  });

  it('leave values under other names readable', () => {
    for (const name of ordinaryNames) {
      expect(scrubSecretValues({ [name]: 'plain-value-abc' }), name).toEqual({
        [name]: 'plain-value-abc',
      });
      for (const text of [
        `${name}=plain-value-abc`,
        `${name}: plain-value-abc`,
        `"${name}": "plain-value-abc"`,
      ]) {
        expect(scrubSecretText(text), name).toBe(text);
      }
    }
  });
});

describe('scrubSecretValues', () => {
  it('masks strings under credential-named keys and scrubs every other string', () => {
    const input = {
      op: 'apply',
      data: {
        token: 'tok_abcdefghijklmnopqrstuvwxyz',
        password: 'p4ssw0rd',
        headers: { authorization: 'Basic dXNlcjpzdXBlcnNlY3JldHBhc3N3b3Jk' },
        credentials: ['first-secret-value-0001', 'second-secret-value-002'],
        note: 'retried with sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz',
        count: 3,
      },
    };
    const out = scrubSecretValues(input);
    expect(out).toEqual({
      op: 'apply',
      data: {
        token: '••••wxyz',
        password: '••••',
        headers: { authorization: '••••b3Jk' },
        credentials: ['••••0001', '••••-002'],
        note: 'retried with ••••WxYz',
        count: 3,
      },
    });
    expect(input.data.password).toBe('p4ssw0rd');
    expect(scrubSecretValues(out)).toEqual(out);
  });

  it('masks values that only start with $, and keeps references and lookups', () => {
    const references = {
      apiKey: '$AI_GATEWAY_API_KEY',
      token: '$_VERCEL_AI_GATEWAY_KEY',
      auth: '$(security find-generic-password -w)',
      secret: envReference,
    };
    expect(scrubSecretValues(references)).toEqual(references);
    expect(
      scrubSecretValues({
        password: '$uperSecret99',
        DB_PASSWORD: '$2b$10$N9qo8uLOickgx2ZMRZoMye',
      })
    ).toEqual({ password: '••••', DB_PASSWORD: '••••oMye' });
  });

  it('masks everything under a credential name, and the value a {name, value} pair names', () => {
    expect(
      scrubSecretValues({
        secret: { value: 'nested-secret-1' },
        apiKey: { primary: 'nested-secret-2', backup: ['nested-secret-3'] },
        env: [
          { name: 'OPENAI_API_KEY', value: 'paired-secret-1' },
          { key: 'DB_PASSWORD', value: { current: 'paired-secret-2' } },
          { name: 'MODEL', value: 'gpt-5' },
          { key: 'model', value: 'gpt-5' },
        ],
      })
    ).toEqual({
      secret: { value: '••••' },
      apiKey: { primary: '••••', backup: ['••••'] },
      env: [
        { name: 'OPENAI_API_KEY', value: '••••' },
        { key: 'DB_PASSWORD', value: { current: '••••' } },
        { name: 'MODEL', value: 'gpt-5' },
        { key: 'model', value: 'gpt-5' },
      ],
    });
  });

  it('leaves key metadata under non-credential names readable', () => {
    const report = {
      keychain: {
        service: 'Vercel AI Gateway',
        gatewayKeys: [
          {
            fingerprint: 'sha256:3f2a9c1b',
            last4: 'wxyz',
            sources: [
              { kind: 'keychain', service: 'Vercel AI Gateway', account: 'a' },
              { kind: 'shell', path: '~/.zshrc' },
              { kind: 'environment', name: 'AI_GATEWAY_API_KEY' },
            ],
          },
        ],
        items: [{ service: 'Vercel AI Gateway', account: 'a', exists: true }],
      },
      keychainService: 'Vercel AI Gateway',
      keyFingerprint: 'sha256:3f2a9c1b',
      maxTokens: 4096,
      tokenizer: 'o200k_base',
      authMethod: 'keychain',
    };
    expect(scrubSecretValues(report)).toEqual(report);
  });

  it('scrubs the given secrets in keys, errors and arrays, and survives cycles', () => {
    const cyclic: Record<string, unknown> = {
      'hunter22-key-name': new Error('failed with hunter22'),
      list: ['hunter22'],
    };
    cyclic.self = cyclic;
    expect(scrubSecretValues(cyclic, ['hunter22'])).toEqual({
      '••••-key-name': { name: 'Error', message: 'failed with ••••' },
      list: ['••••'],
      self: '[circular]',
    });
  });

  it('repeats an object shared by two fields instead of calling it circular', () => {
    const shared = { model: 'gpt-5' };
    expect(
      scrubSecretValues({ x: shared, y: shared, list: [shared, shared] })
    ).toEqual({ x: shared, y: shared, list: [shared, shared] });
  });

  it("keeps an error's name, code and cause, scrubbed, but not its stack", () => {
    const cause = Object.assign(new Error('connect failed with hunter22'), {
      code: 'ECONNREFUSED',
    });
    const error = Object.assign(new TypeError('request failed'), { cause });
    const looped = Object.assign(new Error('looped'), { code: 7 });
    Object.assign(looped, { cause: looped });
    expect(scrubSecretValues({ error, looped }, ['hunter22'])).toEqual({
      error: {
        name: 'TypeError',
        message: 'request failed',
        cause: {
          name: 'Error',
          message: 'connect failed with ••••',
          code: 'ECONNREFUSED',
        },
      },
      looped: {
        name: 'Error',
        message: 'looped',
        code: 7,
        cause: '[circular]',
      },
    });
  });

  it('keeps a parsed __proto__ key as a property', () => {
    const out = scrubSecretValues(
      JSON.parse('{"__proto__":{"token":"proto-secret-value"},"a":1}')
    ) as Record<string, unknown>;
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')?.value).toEqual({
      token: '••••',
    });
    expect(out.a).toBe(1);
    expect(out.token).toBeUndefined();
  });
});
