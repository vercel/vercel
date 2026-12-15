// @ts-check

// Exchanges the job's GitHub OIDC token for a short-lived Vercel access token,
// and revokes it once it is no longer needed. The exchange is granted by the
// `vercel_internal_cli_tarball_deployments` OIDC federation policy in
// vercel/infra (global/projects/oidc-federation-policies.tf), which lets this
// repository's comment-cli-tarball.yml workflow run `vc ls` (read:deployment)
// against the `vercel` project only.

const VERCEL_API = 'https://api.vercel.com';

// The Vercel CLI OAuth client, which the federation policy targets.
const VERCEL_CLI_CLIENT_ID = 'cl_HYyOPBNtFMfHhaUn9L4QPfTZz6TP47bp';

// The policy matches the org's default GitHub OIDC audience.
const GITHUB_OIDC_AUDIENCE = 'https://github.com/vercel';

const VERCEL_TEAM_ID = 'team_nLlpyC6REAqxydlFKbrMDlud';

const MAX_ATTEMPTS = 3;

/** @param {number} ms */
function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * @param {object} params
 * @param {string} params.githubOidcToken
 * @param {string} params.teamId
 * @param {typeof fetch} [params.fetchImpl]
 * @param {(ms: number) => Promise<void>} [params.sleep]
 * @returns {Promise<string>}
 */
async function exchangeToken({
  githubOidcToken,
  teamId,
  fetchImpl = fetch,
  sleep = defaultSleep,
}) {
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    client_id: VERCEL_CLI_CLIENT_ID,
    subject_token_type: 'urn:ietf:params:oauth:token-type:id_token',
    requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    team_id_or_slug: teamId,
    subject_token: githubOidcToken,
  });

  let lastError = '';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let response;
    try {
      response = await fetchImpl(`${VERCEL_API}/login/oauth/token`, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      await sleep(1000 * attempt);
      continue;
    }

    if (response.ok) {
      const json = await response.json().catch(() => ({}));
      if (typeof json.access_token === 'string' && json.access_token) {
        return json.access_token;
      }
      lastError = 'response did not include an access_token';
      break;
    }

    lastError = `HTTP ${response.status}: ${await response.text().catch(() => '')}`;
    if (response.status !== 429 && response.status < 500) {
      break;
    }
    await sleep(1000 * attempt);
  }

  throw new Error(
    `Vercel OIDC token exchange failed (${lastError}). Check the vercel_internal_cli_tarball_deployments OIDC federation policy in vercel/infra.`
  );
}

/**
 * Best-effort: a token that fails to revoke still expires on its own.
 *
 * @param {object} params
 * @param {string} params.token
 * @param {typeof fetch} [params.fetchImpl]
 * @returns {Promise<boolean>} whether the token was revoked
 */
async function revokeToken({ token, fetchImpl = fetch }) {
  try {
    const response = await fetchImpl(`${VERCEL_API}/login/oauth/token/revoke`, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: VERCEL_CLI_CLIENT_ID,
        token,
        token_type_hint: 'access_token',
      }),
      signal: AbortSignal.timeout(30_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * actions/github-script entry point: sets the masked `token` output.
 *
 * @param {{ core: typeof import('@actions/core') }} params
 */
async function exchange({ core }) {
  const githubOidcToken = await core.getIDToken(GITHUB_OIDC_AUDIENCE);
  const token = await exchangeToken({
    githubOidcToken,
    teamId: VERCEL_TEAM_ID,
  });
  core.setSecret(token);
  core.setOutput('token', token);
  core.setOutput('team-id', VERCEL_TEAM_ID);
}

/**
 * actions/github-script entry point: revokes the token passed as VERCEL_TOKEN.
 *
 * @param {{ core: typeof import('@actions/core') }} params
 */
async function revoke({ core }) {
  const token = process.env.VERCEL_TOKEN;
  if (!token) {
    return;
  }
  if (await revokeToken({ token })) {
    core.info('Revoked the Vercel access token.');
  } else {
    core.warning(
      'Failed to revoke the Vercel access token; it remains valid until it expires.'
    );
  }
}

module.exports = {
  VERCEL_TEAM_ID,
  exchange,
  exchangeToken,
  revoke,
  revokeToken,
};
