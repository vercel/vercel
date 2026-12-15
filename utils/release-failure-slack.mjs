// Post a failed Release (Automated) run to Slack when it fails, so a failed
// release is seen at once instead of only in a comment on the merged version
// PR. The message names each job and step that failed in this attempt, links
// to that job's log, and quotes the job's error annotations (`::error::`
// lines) without GitHub's generic "Process completed with exit code N.".
//
// A failed GitHub lookup never stops the post: the message then says the
// failed jobs could not be listed and links the run attempt.
//
// Usage: node utils/release-failure-slack.mjs
// Env: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT,
//   GITHUB_SERVER_URL, GITHUB_SHA, SLACK_WEBHOOK_URL,
//   SELECT_RESULT (needs.select.result), PR (the merged version PR, if found).
// DRY_RUN=1 prints the Slack payload instead of posting it.
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const FAILED = new Set(['failure', 'timed_out', 'cancelled']);
const GENERIC = /^Process completed with exit code \d+\.?$/;
const MAX_ERRORS = 3;
const MAX_ERROR_LENGTH = 300;

// What to do next. Each sentence states how release.yml behaves today, and a
// test guards each claim, so a change to that behavior fails CI and its test
// points back here:
// - `vercel` stays on `canary` until native acceptance passes: "vercel waits
//   on canary until native acceptance passes, then promotes" in
//   test/utils/release-workflow.test.js.
// - Re-run failed jobs is the way to recover, since there is no manual
//   dispatch: "there is no manual dispatch path into publishing or promotion"
//   in utils/release-verification-workflow.test.js.
// - Nothing publishes until selection passes: "selection or payload copy
//   failures block publication" in the same file.
// The release sentence is also the version PR comment in release.yml, in
// GitHub markdown; release-failure-slack.test.js fails if the two drift apart.
export const RELEASE_NEXT_STEP =
  'Packages that already published stay published; if acceptance failed, `vercel` stays on `canary`. Fix the cause, then use *Re-run failed jobs* on the release run.';
export const SELECTION_NEXT_STEP =
  'Nothing was published, since publishing waits for selection. Fix the cause, then use *Re-run failed jobs* on the release run.';

export const get = async path =>
  JSON.parse(
    (await exec('gh', ['api', path], { maxBuffer: 16 * 1024 * 1024 })).stdout
  );

/** Escape text for Slack mrkdwn. */
export function escapeSlack(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * The first line of each of the job's error annotations, minus GitHub's
 * generic exit code line.
 */
export async function errorAnnotations({ get, repository, jobId }) {
  const rows = await get(
    `repos/${repository}/check-runs/${jobId}/annotations?per_page=100`
  );
  return rows
    .filter(row => row.annotation_level === 'failure')
    .map(row => String(row.message ?? '').trim())
    .filter(message => message && !GENERIC.test(message))
    .map(message => message.split('\n')[0].trim());
}

/** Every job of this run attempt that failed, timed out or was cancelled. */
export async function failedJobs({ get, repository, runId, attempt }) {
  const jobs = [];
  for (let page = 1; ; page++) {
    const { jobs: rows = [], total_count: total = 0 } = await get(
      `repos/${repository}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`
    );
    jobs.push(...rows);
    if (rows.length < 100 || jobs.length >= total) break;
  }
  return Promise.all(
    jobs
      .filter(job => FAILED.has(job.conclusion))
      .map(async job => ({
        name: job.name,
        url: job.html_url,
        conclusion: job.conclusion,
        steps: (job.steps ?? [])
          .filter(step => FAILED.has(step.conclusion))
          .map(step => step.name),
        // A missing annotation list must not hide the job itself.
        errors: await errorAnnotations({
          get,
          repository,
          jobId: job.id,
        }).catch(() => []),
      }))
  );
}

function jobLines(job) {
  const status = job.conclusion === 'failure' ? '' : ` (${job.conclusion})`;
  const steps = job.steps.length
    ? `: ${job.steps.map(step => `*${escapeSlack(step)}*`).join(', ')}`
    : '';
  const errors = job.errors.slice(0, MAX_ERRORS).map(error => {
    const text =
      error.length > MAX_ERROR_LENGTH
        ? `${error.slice(0, MAX_ERROR_LENGTH)}…`
        : error;
    return `      ↳ ${escapeSlack(text.replace(/\s+/g, ' '))}`;
  });
  return [
    `• <${job.url}|${escapeSlack(job.name)}>${status}${steps}`,
    ...errors,
  ];
}

/** The Slack message for a failed run attempt. */
export function buildMessage({
  serverUrl,
  repository,
  runId,
  attempt,
  sha,
  commitTitle,
  pr,
  selectResult,
  jobs,
  lookupError,
}) {
  const repoUrl = `${serverUrl}/${repository}`;
  const runUrl = `${repoUrl}/actions/runs/${runId}/attempts/${attempt}`;
  const title = escapeSlack(commitTitle || sha.slice(0, 12));
  const subject = pr
    ? `<${repoUrl}/pull/${pr}|${title}>`
    : `<${repoUrl}/commit/${sha}|${title}>`;
  const selection = selectResult !== 'success';
  const lines = [
    selection
      ? `:red_circle: *Release selection failed* for ${subject} (<${runUrl}|attempt ${attempt}>)`
      : `:red_circle: *Release failed* for ${subject} (<${runUrl}|attempt ${attempt}>)`,
  ];
  if (lookupError) {
    lines.push(
      `Could not list the failed jobs (${escapeSlack(lookupError)}); open the run attempt.`
    );
  } else if (jobs.length) {
    lines.push(...jobs.flatMap(jobLines));
  } else {
    lines.push(
      'No failed job was found in this attempt; open the run attempt.'
    );
  }
  lines.push(selection ? SELECTION_NEXT_STEP : RELEASE_NEXT_STEP);
  return lines.join('\n');
}

/** Post a payload to a Slack incoming webhook. */
export async function postToSlack(url, payload, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `Slack webhook returned ${response.status} ${body.slice(0, 200)}`.trim()
    );
  }
}

export async function main(
  env = process.env,
  { get: api = get, fetchImpl = fetch, log = console.log } = {}
) {
  const repository = env.GITHUB_REPOSITORY ?? '';
  const runId = env.GITHUB_RUN_ID ?? '';
  const attempt = env.GITHUB_RUN_ATTEMPT || '1';
  const sha = env.GITHUB_SHA ?? '';
  const pr = env.PR ?? '';
  const dryRun = Boolean(env.DRY_RUN);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new Error('GITHUB_REPOSITORY must be <owner>/<repo>');
  }
  if (!/^\d+$/.test(runId) || !/^\d+$/.test(attempt)) {
    throw new Error('GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT must be numbers');
  }
  if (!/^[a-f0-9]{40}$/.test(sha)) {
    throw new Error('GITHUB_SHA must be a full commit SHA');
  }
  if (pr && !/^\d+$/.test(pr)) throw new Error('PR must be a number');
  if (!dryRun && !env.SLACK_WEBHOOK_URL) {
    throw new Error(
      'SLACK_WEBHOOK_URL is empty; set the RELEASE_SLACK_WEBHOOK_URL repository secret'
    );
  }

  const commitTitle = await api(`repos/${repository}/commits/${sha}`)
    .then(commit => String(commit?.commit?.message ?? '').split('\n')[0])
    .catch(() => '');
  let jobs = [];
  let lookupError = '';
  try {
    jobs = await failedJobs({ get: api, repository, runId, attempt });
  } catch (error) {
    lookupError = String(error?.message ?? error)
      .split('\n')[0]
      .slice(0, 200);
  }
  const text = buildMessage({
    serverUrl: env.GITHUB_SERVER_URL || 'https://github.com',
    repository,
    runId,
    attempt,
    sha,
    commitTitle,
    pr,
    selectResult: env.SELECT_RESULT || 'success',
    jobs,
    lookupError,
  });
  const payload = { text, unfurl_links: false, unfurl_media: false };
  if (dryRun) {
    log(JSON.stringify(payload, null, 2));
    return payload;
  }
  await postToSlack(env.SLACK_WEBHOOK_URL, payload, fetchImpl);
  log('Posted the release failure to Slack.');
  return payload;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch(error => {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  });
}
