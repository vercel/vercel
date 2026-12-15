const assert = require('node:assert/strict');
const test = globalThis.test || require('node:test').test;
const {
  VERCEL_TEAM_ID,
  exchange,
  exchangeToken,
  revokeToken,
} = require('./vercel-oidc-token');

const noSleep = async () => {};

function response(status, body) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
  });
}

test('exchanges the GitHub OIDC token as the Vercel CLI client', async () => {
  const requests = [];
  const token = await exchangeToken({
    githubOidcToken: 'gh-oidc',
    teamId: 'team_abc',
    sleep: noSleep,
    async fetchImpl(url, init) {
      requests.push({
        url: String(url),
        method: init?.method,
        body: new URLSearchParams(String(init?.body)),
      });
      return response(200, { access_token: 'vercel-token' });
    },
  });

  assert.equal(token, 'vercel-token');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.vercel.com/login/oauth/token');
  assert.equal(requests[0].method, 'POST');
  const body = requests[0].body;
  assert.equal(
    body.get('grant_type'),
    'urn:ietf:params:oauth:grant-type:token-exchange'
  );
  assert.equal(body.get('client_id'), 'cl_HYyOPBNtFMfHhaUn9L4QPfTZz6TP47bp');
  assert.equal(
    body.get('subject_token_type'),
    'urn:ietf:params:oauth:token-type:id_token'
  );
  assert.equal(
    body.get('requested_token_type'),
    'urn:ietf:params:oauth:token-type:access_token'
  );
  assert.equal(body.get('subject_token'), 'gh-oidc');
  assert.equal(body.get('team_id_or_slug'), 'team_abc');
});

test('retries rate limits and network errors', async () => {
  const results = [429, 'network'];
  let calls = 0;
  const token = await exchangeToken({
    githubOidcToken: 'gh-oidc',
    teamId: 'team_abc',
    sleep: noSleep,
    async fetchImpl() {
      calls++;
      const result = results.shift();
      if (result === 'network') throw new Error('socket hang up');
      return result
        ? response(result, 'busy')
        : response(200, { access_token: 'ok' });
    },
  });
  assert.equal(calls, 3);
  assert.equal(token, 'ok');
});

test('retries server errors', async () => {
  const statuses = [500, 502];
  const token = await exchangeToken({
    githubOidcToken: 'gh-oidc',
    teamId: 'team_abc',
    sleep: noSleep,
    async fetchImpl() {
      const status = statuses.shift();
      return status
        ? response(status, 'busy')
        : response(200, { access_token: 'ok' });
    },
  });
  assert.equal(token, 'ok');
});

test('gives up after three attempts', async () => {
  let calls = 0;
  await assert.rejects(
    exchangeToken({
      githubOidcToken: 'gh-oidc',
      teamId: 'team_abc',
      sleep: noSleep,
      async fetchImpl() {
        calls++;
        return response(503, 'busy');
      },
    }),
    /HTTP 503: busy.*vercel_internal_cli_tarball_deployments/
  );
  assert.equal(calls, 3);
});

test('fails without retrying when no policy matches', async () => {
  let calls = 0;
  await assert.rejects(
    exchangeToken({
      githubOidcToken: 'gh-oidc',
      teamId: 'team_abc',
      sleep: noSleep,
      async fetchImpl() {
        calls++;
        return response(403, 'no matching policy');
      },
    }),
    /HTTP 403: no matching policy/
  );
  assert.equal(calls, 1);
});

test('fails when the response has no access token', async () => {
  await assert.rejects(
    exchangeToken({
      githubOidcToken: 'gh-oidc',
      teamId: 'team_abc',
      sleep: noSleep,
      fetchImpl: async () => response(200, {}),
    }),
    /did not include an access_token/
  );
});

test('exchange masks the token and sets the outputs', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => response(200, { access_token: 'secret' });
  const secrets = [];
  const outputs = {};
  const audiences = [];
  try {
    await exchange({
      core: {
        getIDToken: async audience => {
          audiences.push(audience);
          return 'gh-oidc';
        },
        setSecret: value => secrets.push(value),
        setOutput: (name, value) => {
          outputs[name] = value;
        },
      },
    });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(audiences, ['https://github.com/vercel']);
  assert.deepEqual(secrets, ['secret']);
  assert.deepEqual(outputs, { token: 'secret', 'team-id': VERCEL_TEAM_ID });
});

test('revocation failures are reported, not thrown', async () => {
  assert.equal(
    await revokeToken({ token: 't', fetchImpl: async () => response(200, '') }),
    true
  );
  assert.equal(
    await revokeToken({ token: 't', fetchImpl: async () => response(500, '') }),
    false
  );
  assert.equal(
    await revokeToken({
      token: 't',
      fetchImpl: async () => {
        throw new Error('network');
      },
    }),
    false
  );
});
