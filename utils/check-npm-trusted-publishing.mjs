// Check that npm trusted publishing accepts this workflow for each package,
// without publishing anything.
//
// npm publish signs in by exchanging the job's GitHub OIDC token for a
// short-lived publish token for one package. When npm rejects that exchange,
// npm publish silently continues unauthenticated and fails with ENEEDAUTH,
// hiding npm's reason. This performs the same exchange and reports npm's
// response for each package. The returned token is discarded, never printed.
//
// Release and snapshot publishing run it on the whole saved manifest before
// publishing anything, so one refused package can't leave a release half out.
//
// Usage: NPM_PACKAGES='@vercel/a @vercel/b' node utils/check-npm-trusted-publishing.mjs
//    or: NPM_MANIFEST=<saved npm/manifest.json> [NPM_PUBLISH_EXCLUDE='...'] node ...
import { appendFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REGISTRY = 'https://registry.npmjs.org';
const AUDIENCE = 'npm:registry.npmjs.org';
const NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

/** Escape a message for a GitHub Actions `::error::` workflow command. */
export function workflowCommandData(message) {
  return String(message)
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

/** Split a comma- or whitespace-separated list and validate npm names. */
export function parsePackages(input) {
  const names = [
    ...new Set(
      String(input ?? '')
        .split(/[\s,]+/)
        .filter(Boolean)
    ),
  ];
  if (names.length === 0) throw new Error('No packages given');
  const invalid = names.filter(name => !NAME.test(name));
  if (invalid.length) {
    throw new Error(`Invalid package name(s): ${invalid.join(', ')}`);
  }
  return names;
}

/**
 * Every package in a saved npm manifest, minus excluded names. A release with
 * no npm packages (for example Python only) has nothing to check.
 */
export function manifestPackages(manifest, exclude = '') {
  const skip = new Set(
    String(exclude)
      .split(/[\s,]+/)
      .filter(Boolean)
  );
  if (!Array.isArray(manifest?.packages)) {
    throw new Error('Saved npm manifest has no packages array');
  }
  const names = manifest.packages
    .map(pkg => pkg.name)
    .filter(name => !skip.has(name));
  return names.length ? parsePackages(names.join(' ')) : [];
}

/** The GitHub Actions OIDC ID token npm expects. */
export async function githubIdToken(env = process.env, fetchImpl = fetch) {
  const url = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const token = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !token) {
    throw new Error('No GitHub OIDC token; the job needs id-token: write');
  }
  const request = new URL(url);
  request.searchParams.append('audience', AUDIENCE);
  const response = await fetchImpl(request, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new Error(`GitHub OIDC token request failed: ${response.status}`);
  }
  const { value } = await response.json();
  if (!value) throw new Error('GitHub OIDC token response had no value');
  return value;
}

/** Exchange the ID token for one package, as npm publish does. */
export async function checkPackage(name, idToken, fetchImpl = fetch) {
  const escaped = name.replace('/', '%2f');
  const response = await fetchImpl(
    `${REGISTRY}/-/npm/v1/oidc/token/exchange/package/${escaped}`,
    { method: 'POST', headers: { Authorization: `Bearer ${idToken}` } }
  );
  if (response.ok) {
    const body = await response.json().catch(() => ({}));
    return body.token
      ? { name, status: 'ok' }
      : { name, status: 'rejected', detail: 'no token in response' };
  }
  const text = await response.text().catch(() => '');
  let detail = text;
  try {
    const body = JSON.parse(text);
    detail = body.message || body.error || text;
  } catch {}
  return {
    name,
    status: 'rejected',
    detail: `${response.status} ${String(detail).slice(0, 300)}`.trim(),
  };
}

async function main() {
  const names = process.env.NPM_MANIFEST
    ? manifestPackages(
        JSON.parse(await readFile(process.env.NPM_MANIFEST, 'utf8')),
        process.env.NPM_PUBLISH_EXCLUDE
      )
    : parsePackages(process.env.NPM_PACKAGES);
  if (names.length === 0) {
    console.log('No npm packages to publish; nothing to check.');
    return;
  }
  const results = [];
  for (const name of names) {
    // A fresh ID token per package, like separate npm publish calls.
    const result = await checkPackage(name, await githubIdToken());
    console.log(
      `${result.status.padEnd(9)} ${name}${result.detail ? `  ${result.detail}` : ''}`
    );
    if (result.status !== 'ok') {
      // An error annotation, so the Slack release failure alert can quote it.
      console.log(
        `::error::${workflowCommandData(`npm refused trusted publishing for ${name}: ${result.detail}`)}`
      );
    }
    results.push(result);
  }
  const failed = results.filter(r => r.status !== 'ok');
  const summary = [
    `## npm trusted publishing: ${failed.length ? `${failed.length} rejected` : 'all accepted'}`,
    '',
    '| Package | Result | npm response |',
    '| --- | --- | --- |',
    ...results.map(r => `| \`${r.name}\` | ${r.status} | ${r.detail || ''} |`),
    '',
  ].join('\n');
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  if (failed.length) {
    console.error(
      `npm refused trusted publishing for ${failed.length} package(s); nothing was published. Fix their trusted publisher (release.yml in vercel/vercel-internal, environment release), then rerun.`
    );
    process.exitCode = 1;
  }
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  await main();
}
