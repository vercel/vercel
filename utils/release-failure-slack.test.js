const {
  deepStrictEqual: equal,
  match,
  ok,
  rejects,
} = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = globalThis.test || require('node:test').test;
const load = import('./release-failure-slack.mjs');

const repository = 'vercel/vercel-internal';
const sha = 'ef8542c98bfc84aa43e8c3b56432138a25c1e999';
const env = {
  GITHUB_REPOSITORY: repository,
  GITHUB_RUN_ID: '48415556296',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_SHA: sha,
  SELECT_RESULT: 'success',
  PR: '3744',
  SLACK_WEBHOOK_URL: 'https://hooks.slack.test/services/T/B/x',
};
const job = (id, name, conclusion, steps = []) => ({
  id,
  name,
  conclusion,
  html_url: `https://github.com/${repository}/actions/runs/48415556296/job/${id}`,
  steps: steps.map(([name, conclusion]) => ({ name, conclusion })),
});
const publishFailed = job(1, 'Publish saved packages', 'failure', [
  ['Set up job', 'success'],
  ['Check npm trusted publishing for every saved package', 'failure'],
  ['Publish saved npm tarballs, dependencies first and CLI last', 'skipped'],
]);

// A fake `gh api` that answers the paths this script reads.
function fakeGet(routes) {
  const calls = [];
  const get = async path => {
    calls.push(path);
    for (const [prefix, answer] of Object.entries(routes)) {
      if (path.startsWith(prefix)) {
        return typeof answer === 'function' ? answer(path) : answer;
      }
    }
    throw new Error(`Unexpected gh api ${path}`);
  };
  return { get, calls };
}
const runRoutes = (jobs, annotations = {}) => ({
  [`repos/${repository}/commits/${sha}`]: {
    commit: { message: 'Version Packages (#3744)\n\nbody' },
  },
  [`repos/${repository}/actions/runs/48415556296/attempts/1/jobs`]: {
    total_count: jobs.length,
    jobs,
  },
  [`repos/${repository}/check-runs/`]: path =>
    annotations[path.split('/')[4]] ?? [],
});

test('escapes Slack mrkdwn control characters', async () => {
  const { escapeSlack } = await load;
  equal(escapeSlack('a < b && c > d'), 'a &lt; b &amp;&amp; c &gt; d');
});

test('lists failed, timed out and cancelled jobs of this attempt with their failed steps', async () => {
  const { failedJobs } = await load;
  const { get, calls } = fakeGet(
    runRoutes(
      [
        job(9, 'Select release', 'success', [['Select', 'success']]),
        publishFailed,
        job(2, 'Native npm acceptance / win32-arm64', 'timed_out'),
        job(3, 'Native npm acceptance / linux-x64', 'cancelled'),
        job(4, 'Promote release to latest', 'skipped'),
      ],
      {
        1: [
          { annotation_level: 'warning', message: 'ubuntu-latest moves' },
          {
            annotation_level: 'failure',
            message:
              'npm refused trusted publishing for @vercel/detect-agent: 404 OIDC token exchange error - package not found',
          },
          {
            annotation_level: 'failure',
            message: 'Process completed with exit code 1.',
          },
        ],
        2: [
          {
            annotation_level: 'failure',
            message: 'first line\n+ actual - expected',
          },
        ],
      }
    )
  );
  const jobs = await failedJobs({
    get,
    repository,
    runId: '48415556296',
    attempt: '1',
  });
  equal(
    jobs.map(({ name, conclusion, steps, errors }) => ({
      name,
      conclusion,
      steps,
      errors,
    })),
    [
      {
        name: 'Publish saved packages',
        conclusion: 'failure',
        steps: ['Check npm trusted publishing for every saved package'],
        errors: [
          'npm refused trusted publishing for @vercel/detect-agent: 404 OIDC token exchange error - package not found',
        ],
      },
      {
        name: 'Native npm acceptance / win32-arm64',
        conclusion: 'timed_out',
        steps: [],
        errors: ['first line'],
      },
      {
        name: 'Native npm acceptance / linux-x64',
        conclusion: 'cancelled',
        steps: [],
        errors: [],
      },
    ]
  );
  match(calls[0], /\/attempts\/1\/jobs\?per_page=100&page=1$/);
});

test('reads every page of jobs', async () => {
  const { failedJobs } = await load;
  const many = Array.from({ length: 100 }, (_, i) =>
    job(100 + i, `ok ${i}`, 'success')
  );
  const { get, calls } = fakeGet({
    [`repos/${repository}/actions/runs/1/attempts/2/jobs`]: path =>
      path.endsWith('page=1')
        ? { total_count: 101, jobs: many }
        : { total_count: 101, jobs: [publishFailed] },
    [`repos/${repository}/check-runs/`]: [],
  });
  const jobs = await failedJobs({ get, repository, runId: '1', attempt: '2' });
  equal(
    jobs.map(j => j.name),
    ['Publish saved packages']
  );
  equal(calls.filter(path => path.includes('/jobs?')).length, 2);
});

test('a job whose annotations cannot be read is still listed', async () => {
  const { failedJobs } = await load;
  const { get } = fakeGet({
    [`repos/${repository}/actions/runs/1/attempts/1/jobs`]: {
      total_count: 1,
      jobs: [publishFailed],
    },
    [`repos/${repository}/check-runs/`]: () => {
      throw new Error('HTTP 403');
    },
  });
  const jobs = await failedJobs({ get, repository, runId: '1', attempt: '1' });
  equal(jobs.length, 1);
  equal(jobs[0].errors, []);
});

test('names the failed job, step and error, and links this attempt and the version PR', async () => {
  const { main } = await load;
  const posts = [];
  const fetchImpl = async (url, init) => {
    posts.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, text: async () => 'ok' };
  };
  const { get } = fakeGet(
    runRoutes([publishFailed], {
      1: [
        {
          annotation_level: 'failure',
          message:
            'npm refused trusted publishing for @vercel/detect-agent: 404 OIDC token exchange error - package not found',
        },
      ],
    })
  );
  await main(env, { get, fetchImpl, log: () => {} });
  equal(posts.length, 1);
  equal(posts[0].url, env.SLACK_WEBHOOK_URL);
  equal(posts[0].body.unfurl_links, false);
  equal(posts[0].body.text.split('\n'), [
    ':red_circle: *Release failed* for <https://github.com/vercel/vercel-internal/pull/3744|Version Packages (#3744)> (<https://github.com/vercel/vercel-internal/actions/runs/48415556296/attempts/1|attempt 1>)',
    '• <https://github.com/vercel/vercel-internal/actions/runs/48415556296/job/1|Publish saved packages>: *Check npm trusted publishing for every saved package*',
    '      ↳ npm refused trusted publishing for @vercel/detect-agent: 404 OIDC token exchange error - package not found',
    'Packages that already published stay published; if acceptance failed, `vercel` stays on `canary`. Fix the cause, then use *Re-run failed jobs* on the release run.',
  ]);
});

test('a selection failure links the commit and says nothing was published', async () => {
  const { main } = await load;
  const select = job(5, 'Select release', 'failure', [
    [
      'Find merged version PR, candidate commit and its release build',
      'failure',
    ],
  ]);
  const { get } = fakeGet(runRoutes([select]));
  const payload = await main(
    { ...env, SELECT_RESULT: 'failure', PR: '', DRY_RUN: '1' },
    { get, log: () => {} }
  );
  const lines = payload.text.split('\n');
  equal(
    lines[0],
    `:red_circle: *Release selection failed* for <https://github.com/vercel/vercel-internal/commit/${sha}|Version Packages (#3744)> (<https://github.com/vercel/vercel-internal/actions/runs/48415556296/attempts/1|attempt 1>)`
  );
  match(lines[1], /\|Select release>: \*Find merged version PR/);
  match(lines[2], /^Nothing was published/);
});

test('still posts, with the run link, when the failed jobs cannot be listed', async () => {
  const { main } = await load;
  const posts = [];
  const fetchImpl = async (_url, init) => {
    posts.push(JSON.parse(init.body));
    return { ok: true, status: 200, text: async () => 'ok' };
  };
  const get = async () => {
    throw new Error('gh: HTTP 502\nmore');
  };
  await main(env, { get, fetchImpl, log: () => {} });
  const lines = posts[0].text.split('\n');
  match(
    lines[0],
    new RegExp(`\\|${sha.slice(0, 12)}> \\(<.*/attempts/1\\|attempt 1>\\)$`)
  );
  equal(
    lines[1],
    'Could not list the failed jobs (gh: HTTP 502); open the run attempt.'
  );
});

test('fails loudly without a webhook, and on a rejected post', async () => {
  const { main } = await load;
  const { get } = fakeGet(runRoutes([publishFailed]));
  await rejects(
    main({ ...env, SLACK_WEBHOOK_URL: '' }, { get, log: () => {} }),
    /RELEASE_SLACK_WEBHOOK_URL/
  );
  const fetchImpl = async () => ({
    ok: false,
    status: 404,
    text: async () => 'no_service',
  });
  await rejects(
    main(env, { get, fetchImpl, log: () => {} }),
    /Slack webhook returned 404 no_service/
  );
});

test('validates the run identity before reading anything', async () => {
  const { main } = await load;
  const get = async () => {
    throw new Error('must not be called');
  };
  for (const [key, value] of [
    ['GITHUB_REPOSITORY', 'vercel/x y'],
    ['GITHUB_RUN_ID', '1;id'],
    ['GITHUB_SHA', 'abc'],
    ['PR', '12a'],
  ]) {
    await rejects(main({ ...env, [key]: value }, { get, log: () => {} }));
  }
});

test('the Slack next step matches the version PR comment in release.yml', async () => {
  const { RELEASE_NEXT_STEP } = await load;
  const workflow = readFileSync(
    join(__dirname, '..', '.github/workflows/release.yml'),
    'utf8'
  );
  // The comment is a bash string (escaped backticks); GitHub bolds **x**.
  const comment = workflow.replace(/\\`/g, '`');
  const markdown = RELEASE_NEXT_STEP.replace(/\*([^*]+)\*/g, '**$1**');
  ok(
    comment.includes(`"Release failed. ${markdown}"`),
    'Update the PR comment in release.yml and RELEASE_NEXT_STEP together'
  );
});
