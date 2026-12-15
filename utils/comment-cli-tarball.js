const path = require('node:path');
const { getPythonPackages } = require('./get-python-packages');
const {
  validateDeploymentUrl,
  validatePackage,
  validateWheelMetadata,
} = require('./resolve-python-wheel-env');
const { VERCEL_TEAM_ID } = require('./vercel-oidc-token');

const heading = '## 📦 CLI Tarball Ready';
const marker = '<!-- vercel-cli-tarball -->';

// The `vercel` project, whose deployment.ready dispatches trigger this
// workflow. It predates `prj_` IDs.
const VERCEL_PROJECT_ID = 'QmcQ2AGNAWeR6ZJCWAhqhbixxvWbgvsR2LMT4fzmTfY9SK';
// GitHub's ID for vercel/vercel-internal, which Git deployments record in
// `gitSource.repoId`.
const GITHUB_REPO_ID = '1300946831';
const MAX_VERCEL_API_ATTEMPTS = 3;

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isCurrentPr(pull, sha) {
  return (
    Number.isSafeInteger(pull?.number) &&
    pull.number > 0 &&
    pull.state === 'open' &&
    pull.base?.repo?.full_name === 'vercel/vercel-internal' &&
    pull.head?.sha === sha &&
    pull.title !== 'Version Packages'
  );
}

// `GET /v13/deployments/:idOrUrl` takes a deployment ID or hostname.
async function getVercelDeployment(
  idOrUrl,
  { token, teamId, fetchImpl, sleep }
) {
  const url = new URL(
    `/v13/deployments/${encodeURIComponent(idOrUrl)}`,
    'https://api.vercel.com'
  );
  url.searchParams.set('teamId', teamId);
  let lastError = '';
  for (let attempt = 1; attempt <= MAX_VERCEL_API_ATTEMPTS; attempt++) {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      await sleep(1000 * attempt);
      continue;
    }
    if (response.ok) return response.json();
    lastError = `HTTP ${response.status}`;
    if (response.status !== 429 && response.status < 500) break;
    await sleep(1000 * attempt);
  }
  throw new Error(`Vercel deployment lookup failed (${lastError})`);
}

/**
 * Checks, with the Vercel API, that the deployment served at `origin`, the URL
 * from the untrusted dispatch payload, is a ready preview that Vercel's Git
 * integration built from `sha` of vercel/vercel-internal, in the `vercel`
 * project.
 *
 * Only `source: git` deployments with a matching `gitSource` are trusted. CLI
 * uploads, and redeploys of them, carry CLI-supplied `meta.githubCommit*`
 * values and have no `gitSource`.
 */
async function verifyDeployment(sha, origin, options) {
  const deployment = await getVercelDeployment(
    new URL(origin).hostname,
    options
  );
  let deploymentOrigin;
  try {
    deploymentOrigin = validateDeploymentUrl(`https://${deployment?.url}`);
  } catch {}
  const gitSource = deployment?.gitSource;
  if (
    typeof deployment?.id !== 'string' ||
    !deployment.id.startsWith('dpl_') ||
    deployment.projectId !== VERCEL_PROJECT_ID ||
    deployment.ownerId !== options.teamId ||
    deployment.readyState !== 'READY' ||
    deployment.target === 'production' ||
    deployment.source !== 'git' ||
    gitSource?.type !== 'github' ||
    String(gitSource.repoId) !== GITHUB_REPO_ID ||
    gitSource.sha !== sha ||
    deployment.meta?.githubCommitSha !== sha ||
    deploymentOrigin !== origin
  )
    throw new Error(
      'Preview URL is not a verified Vercel deployment for this commit.'
    );
  return deployment;
}

/** Resolves to a function that returns the comment for a PR number. */
async function buildComment(origin, packages, fetchImpl) {
  let builds = '### Use in project builds\n\n';
  builds +=
    "To build a project with this PR's CLI and Builders, add to its `vercel.json`:\n\n";
  builds += '```json\n';
  builds += JSON.stringify(
    {
      build: {
        env: { VERCEL_CLI_VERSION: `vercel@${origin}/tarballs/vercel.tgz` },
      },
    },
    null,
    2
  );
  builds += '\n```\n';

  let wheels = '';
  // Descriptors and tooling come from the trusted workflow commit, not the PR.
  for (const entry of packages) {
    const pkg = validatePackage(entry);
    if (
      typeof pkg.title !== 'string' ||
      pkg.title.length > 100 ||
      pkg.title.match(/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/)?.[0] !== pkg.title
    )
      throw new Error('Invalid Python package title');
    const response = await fetchImpl(
      `${origin}/tarballs/${pkg.packageDir}-wheel.json`,
      { redirect: 'error', signal: AbortSignal.timeout(15000) }
    );
    if (response.status === 404) continue;
    if (!response.ok) throw new Error('Python wheel metadata request failed');
    const filename = validateWheelMetadata(await response.json());
    wheels += `\n### Python ${pkg.title} Wheel\n\n`;
    wheels += `A \`${pkg.packageName}\` wheel was also built for this PR.\n`;
    wheels +=
      'To use in your Python project builds, also set this environment variable:\n\n';
    wheels += `\`\`\`\n${pkg.envName}="${pkg.packageName} @ ${origin}/tarballs/${filename}"\n\`\`\`\n`;
  }

  // `npx <tarball>` can't run the CLI: a preview has no native package on
  // npm, and `vercel` doesn't fall back to the JS CLI on macOS, Linux or
  // Windows.
  return prNumber => {
    let local = '\n### Run locally\n\n';
    local += `\`\`\`bash\nvercel version use pr/${prNumber}\n\`\`\`\n\n`;
    local +=
      "This needs a CLI installed with the installer, on macOS arm64 or Linux x64. The PR Binaries workflow builds this push's binary after the preview is ready, so it is available a few minutes after this comment.\n";
    return `${marker}\n${heading}\n\n${builds}${wheels}${local}\n---\n*This comment is automatically generated*`;
  };
}

async function commentCliTarball({
  github,
  context,
  core,
  fetchImpl = fetch,
  getPackages = () => getPythonPackages(path.resolve(__dirname, '..')),
  // Passed by the workflow from the OIDC and resolve-vercel-deployment steps.
  vercelToken,
  resolvedDeploymentId,
  vercelFetchImpl = fetch,
  sleep = defaultSleep,
}) {
  if (
    context.eventName !== 'repository_dispatch' ||
    context.repo.owner !== 'vercel' ||
    context.repo.repo !== 'vercel-internal' ||
    context.payload.client_payload?.environment !== 'preview'
  )
    return;
  const payload = context.payload.client_payload;
  const sha = payload.git?.sha;
  if (
    typeof sha !== 'string' ||
    sha.length !== 40 ||
    !/^[a-f0-9]{40}$/.test(sha)
  ) {
    throw new Error('Invalid preview commit SHA');
  }
  const origin = validateDeploymentUrl(payload.url);
  if (typeof vercelToken !== 'string' || !vercelToken)
    throw new Error('Missing Vercel token');
  const repo = context.repo;
  const pulls = await github.paginate(
    github.rest.repos.listPullRequestsAssociatedWithCommit,
    { ...repo, commit_sha: sha, per_page: 100 }
  );
  const candidates = pulls.filter(pull => isCurrentPr(pull, sha));
  if (candidates.length === 0) {
    core.info('No current open PR for this preview; skipping tarball comment.');
    return;
  }

  const deployment = await verifyDeployment(sha, origin, {
    token: vercelToken,
    teamId: VERCEL_TEAM_ID,
    fetchImpl: vercelFetchImpl,
    sleep,
  });
  if (resolvedDeploymentId && resolvedDeploymentId !== deployment.id)
    core.info(
      `Verified the dispatched deployment ${deployment.id}; the resolve step returned ${resolvedDeploymentId}, a different deployment.`
    );
  // All metadata is validated before any comment is created or updated.
  const commentFor = await buildComment(origin, getPackages(), fetchImpl);
  for (const candidate of candidates) {
    const body = commentFor(candidate.number);
    const comments = await github.paginate(github.rest.issues.listComments, {
      ...repo,
      issue_number: candidate.number,
      per_page: 100,
    });
    const { data: current } = await github.rest.pulls.get({
      ...repo,
      pull_number: candidate.number,
    });
    if (current.number !== candidate.number || !isCurrentPr(current, sha)) {
      core.info(
        'PR changed while preparing the comment; skipping stale preview.'
      );
      continue;
    }
    const existing = comments.find(
      comment =>
        comment.user?.login === 'github-actions[bot]' &&
        comment.user.type === 'Bot' &&
        typeof comment.body === 'string' &&
        (comment.body.includes(marker) || comment.body.includes(heading))
    );
    if (existing) {
      await github.rest.issues.updateComment({
        ...repo,
        comment_id: existing.id,
        body,
      });
    } else {
      await github.rest.issues.createComment({
        ...repo,
        issue_number: candidate.number,
        body,
      });
    }
  }
}

module.exports = { commentCliTarball };
