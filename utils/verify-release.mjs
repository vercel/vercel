// Find the merged version PR, its exact candidate commit H, and the release
// payloads that Prepare Release (a trusted main run) built for H.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const branch = 'manual-version-packages';
const planPath = '.release-plan.json';
const preparationWorkflow = '.github/workflows/version-packages.yml';

export const get = async path =>
  JSON.parse(
    (await exec('gh', ['api', path], { maxBuffer: 16 * 1024 * 1024 })).stdout
  );

async function list(get, path, key) {
  const all = [];
  for (let page = 1; ; page++) {
    const response = await get(
      `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`
    );
    const rows = key ? response[key] : response;
    all.push(...rows);
    if (rows.length < 100) return all;
  }
}

// A full rerun repeats selection. Use the first successful copy in this
// Release run, even if Prepare Release has since built different files.
// Check job history so a deleted copy cannot look like a failed first save.
export async function findSavedPayload({ api, runId, runAttempt }) {
  assert(Number.isSafeInteger(runId) && runId > 0, 'Invalid release run ID');
  assert(
    Number.isSafeInteger(runAttempt) && runAttempt > 0,
    'Invalid release attempt'
  );
  if (runAttempt === 1) return null;

  const path = `actions/runs/${runId}`;
  const jobs = await list(api, `${path}/jobs?filter=all`, 'jobs');
  const previous = jobs.filter(job => job.run_attempt < runAttempt);
  assert(previous.length, 'Cannot verify previous release attempts');
  const copies = previous.filter(
    job =>
      job.name === 'Copy release payloads from the preparation run' &&
      job.conclusion === 'success'
  );
  if (!copies.length) {
    assert(
      !previous.some(
        job =>
          job.name === 'Publish saved packages' && job.conclusion !== 'skipped'
      ),
      'Cannot identify the original files for a previous publish'
    );
    return null;
  }
  const first = Math.min(...copies.map(job => job.run_attempt));
  assert(
    Number.isSafeInteger(first) && first > 0,
    'Invalid original release attempt'
  );
  const artifacts = await list(api, `${path}/artifacts`, 'artifacts');
  const matches = artifacts.filter(
    artifact => artifact.name === `release-payloads-attempt-${first}`
  );
  const [saved] = matches;
  assert(
    matches.length === 1 &&
      saved.expired === false &&
      saved.workflow_run?.id === runId &&
      Number.isSafeInteger(saved.id) &&
      saved.id > 0,
    `Cannot reuse the original files from release run ${runId} attempt ${first}. Check the saved release artifact.`
  );
  return saved.id;
}

export async function resolveRelease({
  get,
  repository,
  mergeSha,
  runId,
  runAttempt,
}) {
  assert.match(mergeSha, /^[a-f0-9]{40}$/);
  const api = path => get(`repos/${repository}/${path}`);
  const candidates = (
    await list(get, `repos/${repository}/commits/${mergeSha}/pulls`)
  ).filter(pr => pr.head.ref === branch && pr.base.ref === 'main');
  if (!candidates.length) {
    // Ordinary main pushes are not releases. A merge that changes the plan is,
    // so a missing or lagging PR association must fail rather than skip.
    // Compare the plan blob on both sides; commit file lists stop at 300 files.
    const { parents = [] } = await api(`commits/${mergeSha}`);
    const planBlob = async ref => {
      try {
        return (await api(`contents/${planPath}?ref=${ref}`)).sha;
      } catch (error) {
        if (/HTTP 404/.test(`${error?.stderr ?? ''} ${error?.message ?? ''}`)) {
          return null;
        }
        throw error;
      }
    };
    const before = parents[0] ? await planBlob(parents[0].sha) : null;
    assert.equal(
      await planBlob(mergeSha),
      before,
      `${mergeSha} changes ${planPath} but no merged version PR was found; rerun once GitHub links the PR`
    );
    return null;
  }
  assert.equal(candidates.length, 1, 'Expected one version PR');

  const pr = await api(`pulls/${candidates[0].number}`);
  assert(
    pr.merged &&
      pr.merge_commit_sha === mergeSha &&
      pr.base.ref === 'main' &&
      pr.head.ref === branch &&
      pr.head.repo.full_name === repository,
    'Expected the merged same-repository version PR'
  );
  assert.match(pr.head.sha, /^[a-f0-9]{40}$/);

  const content = await api(`contents/${planPath}?ref=${pr.head.sha}`);
  const plan = JSON.parse(
    Buffer.from(content.content, 'base64').toString('utf8')
  );
  const cli = plan.releases.find(p => p.name === 'vercel' && p.type !== 'none');
  const release = {
    candidateSha: pr.head.sha,
    prNumber: pr.number,
    cliVersion: cli?.newVersion || '',
  };
  const savedPayloadId = await findSavedPayload({ api, runId, runAttempt });
  if (savedPayloadId) return { ...release, savedPayloadId };
  const build = await findPreparationBuild({
    api,
    repository,
    candidateSha: pr.head.sha,
  });
  return {
    ...release,
    preparationRunId: build.runId,
    payloadArtifactId: build.payloadId,
  };
}

// H commits .release-candidate.json with the Prepare Release run that
// created it. That run also built, assembled and checked H; release publishes
// only those files.
export async function findPreparationBuild({ api, repository, candidateSha }) {
  const receipt = await api(
    `contents/.release-candidate.json?ref=${candidateSha}`
  );
  const { preparationRunId: runId } = JSON.parse(
    Buffer.from(receipt.content, 'base64').toString('utf8')
  );
  assert(
    Number.isSafeInteger(runId) && runId > 0,
    `${candidateSha} has no preparation run ID; rerun Prepare Release`
  );
  const run = await api(`actions/runs/${runId}`);
  const { parents = [] } = await api(`commits/${candidateSha}`);
  assert(
    run.id === runId &&
      run.path === preparationWorkflow &&
      run.event === 'workflow_dispatch' &&
      run.head_branch === 'main' &&
      run.repository?.full_name === repository &&
      parents.length === 1 &&
      run.head_sha === parents[0].sha,
    `Preparation run ${runId} is not Prepare Release on main for ${candidateSha}`
  );
  assert.equal(
    run.conclusion,
    'success',
    `The release build for ${candidateSha} is not ready (${run.status}/${run.conclusion}); wait for or rerun preparation run ${run.id}, then re-run this release`
  );
  // Release and snapshot builds (and reruns) can exceed one page of artifacts.
  const runArtifacts = await list(
    api,
    `actions/runs/${run.id}/artifacts`,
    'artifacts'
  );
  const prefix = `release-payloads-${candidateSha}-attempt-`;
  const attempt = artifact => Number(artifact.name.slice(prefix.length));
  const payloads = runArtifacts
    .filter(
      artifact =>
        artifact.name.startsWith(prefix) &&
        !artifact.expired &&
        Number.isInteger(attempt(artifact))
    )
    .sort((a, b) => attempt(b) - attempt(a));
  assert(
    payloads.length,
    `Preparation run ${run.id} has no unexpired release payloads for ${candidateSha}; rerun Prepare Release`
  );
  return { runId: run.id, payloadId: payloads[0].id };
}

export async function main(env = process.env) {
  assert.equal(env.GITHUB_REF, 'refs/heads/main', 'Releases run on main');
  const output = (name, value) =>
    appendFile(env.GITHUB_OUTPUT, `${name}=${value}\n`);
  const release = await resolveRelease({
    get,
    repository: env.GITHUB_REPOSITORY,
    mergeSha: env.GITHUB_SHA,
    runId: Number(env.GITHUB_RUN_ID),
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT),
  });
  if (!release) {
    await output('release', 'false');
    return;
  }
  await output('release', 'true');
  await output('candidate-sha', release.candidateSha);
  await output('cli-version', release.cliVersion);
  if (release.savedPayloadId) {
    await output('saved-payload-id', release.savedPayloadId);
  } else {
    await output('preparation-run', release.preparationRunId);
    await output('payload-id', release.payloadArtifactId);
  }
  await output('pr-number', release.prNumber);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch(error => {
    // An error annotation, so the Slack release failure alert can quote it.
    const message = String(error.message)
      .replace(/%/g, '%25')
      .replace(/\r/g, '%0D')
      .replace(/\n/g, '%0A');
    console.error(`::error::${message}`);
    process.exitCode = 1;
  });
}
