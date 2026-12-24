const {
  deepStrictEqual: equal,
  rejects,
  throws,
} = require('node:assert/strict');
const test = globalThis.test || require('node:test').test;
const load = import('./check-npm-trusted-publishing.mjs');

const respond = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

test('parses comma- and space-separated npm package names', async () => {
  const { parsePackages } = await load;
  equal(parsePackages(' @vercel/agent-setup, vercel\n@vercel/agent-setup '), [
    '@vercel/agent-setup',
    'vercel',
  ]);
  throws(() => parsePackages(' , '), /No packages given/);
  throws(() => parsePackages('@vercel/a $(id)'), /Invalid package name/);
  throws(() => parsePackages('../etc'), /Invalid package name/);
});

test('requests the GitHub ID token with the npm audience', async () => {
  const { githubIdToken } = await load;
  const calls = [];
  const token = await githubIdToken(
    {
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://gh.example/token?api-version=2',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
    },
    async (url, init) => {
      calls.push([String(url), init.headers.Authorization]);
      return respond(200, { value: 'id-token' });
    }
  );
  equal(token, 'id-token');
  equal(calls, [
    [
      'https://gh.example/token?api-version=2&audience=npm%3Aregistry.npmjs.org',
      'Bearer request-token',
    ],
  ]);
  await rejects(
    githubIdToken({}, async () => {}),
    /id-token: write/
  );
});

test('exchanges the token per package and reports npm’s reason without the token', async () => {
  const { checkPackage } = await load;
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, init.method, init.headers.Authorization]);
    return url.endsWith('/@vercel%2fagent-setup')
      ? respond(404, { message: 'No trusted publisher matches this workflow' })
      : respond(201, { token: 'npm_secret' });
  };
  equal(await checkPackage('vercel', 'id', fetchImpl), {
    name: 'vercel',
    status: 'ok',
  });
  equal(await checkPackage('@vercel/agent-setup', 'id', fetchImpl), {
    name: '@vercel/agent-setup',
    status: 'rejected',
    detail: '404 No trusted publisher matches this workflow',
  });
  equal(calls, [
    [
      'https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/vercel',
      'POST',
      'Bearer id',
    ],
    [
      'https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/@vercel%2fagent-setup',
      'POST',
      'Bearer id',
    ],
  ]);
  equal(
    await checkPackage('vercel', 'id', async () =>
      respond(500, 'upstream down')
    ),
    { name: 'vercel', status: 'rejected', detail: '500 upstream down' }
  );
  equal(await checkPackage('vercel', 'id', async () => respond(200, {})), {
    name: 'vercel',
    status: 'rejected',
    detail: 'no token in response',
  });
});

test('reads every package from a saved manifest, minus excluded ones', async () => {
  const { manifestPackages } = await load;
  const manifest = {
    packages: [
      { name: '@vercel/node' },
      { name: '@vercel/agent-setup' },
      { name: 'vercel' },
    ],
  };
  equal(manifestPackages(manifest), [
    '@vercel/node',
    '@vercel/agent-setup',
    'vercel',
  ]);
  equal(manifestPackages(manifest, '@vercel/agent-setup, vercel'), [
    '@vercel/node',
  ]);
  throws(() => manifestPackages({}), /no packages array/);
  // Python-only releases save an empty npm manifest; nothing to check.
  equal(manifestPackages({ packages: [] }), []);
  equal(manifestPackages({ packages: [{ name: 'vercel' }] }, 'vercel'), []);
  throws(
    () => manifestPackages({ packages: [{ name: '$(id)' }] }),
    /Invalid package name/
  );
});

test('an empty saved manifest exits successfully without requesting tokens', async () => {
  const { execFile } = require('node:child_process');
  const { mkdtemp, writeFile } = require('node:fs/promises');
  const { join } = require('node:path');
  const { tmpdir } = require('node:os');
  const dir = await mkdtemp(join(tmpdir(), 'trust-check-'));
  const manifest = join(dir, 'manifest.json');
  await writeFile(manifest, JSON.stringify({ packages: [] }));
  const env = { ...process.env, NPM_MANIFEST: manifest };
  delete env.ACTIONS_ID_TOKEN_REQUEST_URL;
  delete env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  const stdout = await new Promise((resolve, reject) =>
    execFile(
      process.execPath,
      [join(__dirname, 'check-npm-trusted-publishing.mjs')],
      { env },
      (error, out) => (error ? reject(error) : resolve(out))
    )
  );
  equal(stdout.trim(), 'No npm packages to publish; nothing to check.');
});

test('escapes a rejection for a GitHub Actions error annotation', async () => {
  const { workflowCommandData } = await load;
  equal(
    workflowCommandData('@vercel/a: 100% refused\r\nsecond line'),
    '@vercel/a: 100%25 refused%0D%0Asecond line'
  );
});
