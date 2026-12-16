const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = globalThis.test || require('node:test').test;
const { commentCliTarball } = require('./comment-cli-tarball');

const sha = 'a'.repeat(40);
const origin = 'https://vercel-preview.vercel.sh';
const deploymentId = 'dpl_FfLki1T4Sxpa2mwjcnw32GhNKTYu';
const pull = {
  number: 17,
  state: 'open',
  title: 'Fix something',
  head: { sha },
  base: { repo: { full_name: 'vercel/vercel-internal' } },
};
const deployment = {
  id: deploymentId,
  url: 'vercel-preview.vercel.sh',
  projectId: 'QmcQ2AGNAWeR6ZJCWAhqhbixxvWbgvsR2LMT4fzmTfY9SK',
  ownerId: 'team_nLlpyC6REAqxydlFKbrMDlud',
  readyState: 'READY',
  target: null,
  source: 'git',
  gitSource: {
    type: 'github',
    repoId: 1300946831,
    ref: 'fix-something',
    sha,
    prId: null,
  },
  meta: {
    githubCommitOrg: 'vercel',
    githubCommitRepo: 'vercel-internal',
    githubCommitSha: sha,
  },
};
const pkg = {
  packageDir: 'vercel-runtime',
  packageName: 'vercel-runtime',
  title: 'Runtime',
};
const filename = 'vercel_runtime-1.2.3-py3-none-any.whl';

function harness(options = {}) {
  const calls = {
    api: [],
    fetch: [],
    writes: [],
    packages: 0,
    vercel: [],
    info: [],
  };
  const context = {
    eventName: 'repository_dispatch',
    repo: { owner: 'vercel', repo: 'vercel-internal' },
    payload: {
      client_payload: {
        environment: 'preview',
        git: { sha },
        url: origin,
        ...options.payload,
      },
    },
    ...options.context,
  };
  const github = {
    rest: {
      repos: {
        listPullRequestsAssociatedWithCommit: 'pulls',
      },
      issues: {
        listComments: 'comments',
        createComment: async args =>
          calls.writes.push({ method: 'create', ...args }),
        updateComment: async args =>
          calls.writes.push({ method: 'update', ...args }),
      },
      pulls: {
        get: async args => {
          calls.api.push({ method: 'current', ...args });
          return { data: options.current ?? pull };
        },
      },
    },
    paginate: async (method, args) => {
      calls.api.push({ method, ...args });
      switch (method) {
        case 'pulls':
          return options.pulls ?? [pull];
        case 'comments':
          return options.comments ?? [];
        default:
          return [];
      }
    },
  };
  return {
    calls,
    run: () =>
      commentCliTarball({
        github,
        context,
        core: { info: message => calls.info.push(message) },
        getPackages: () => {
          calls.packages++;
          return options.packages ?? [pkg];
        },
        fetchImpl: async (url, init) => {
          calls.fetch.push({ url, init });
          assert.equal(init.redirect, 'error');
          assert.ok(init.signal instanceof AbortSignal);
          assert.equal(init.headers, undefined);
          if (options.fetchError) throw new Error('network error');
          return options.response ?? new Response(JSON.stringify({ filename }));
        },
        vercelToken: 'vercelToken' in options ? options.vercelToken : 'token',
        resolvedDeploymentId:
          'resolvedDeploymentId' in options
            ? options.resolvedDeploymentId
            : deploymentId,
        vercelFetchImpl: async (url, init) => {
          calls.vercel.push({ url: String(url), init });
          const result =
            typeof options.vercel === 'function'
              ? options.vercel(calls.vercel.length)
              : 'vercel' in options
                ? options.vercel
                : deployment;
          if (result instanceof Error) throw result;
          if (result instanceof Response) return result;
          return new Response(JSON.stringify(result));
        },
        sleep: async () => {},
      }),
  };
}

test('posts CLI instructions and validated Python wheel links', async () => {
  const { run, calls } = harness();
  await run();
  assert.equal(calls.writes.length, 1);
  const comment = calls.writes[0];
  assert.equal(comment.method, 'create');
  assert.equal(comment.issue_number, 17);
  assert.equal(comment.repo, 'vercel-internal');
  assert.ok(comment.body.includes('vercel version use pr/17'));
  assert.ok(!comment.body.includes('npx '));
  assert.ok(
    comment.body.includes(
      `"VERCEL_CLI_VERSION": "vercel@${origin}/tarballs/vercel.tgz"`
    )
  );
  assert.ok(comment.body.includes('### Python Runtime Wheel'));
  assert.ok(
    comment.body.includes(
      `VERCEL_RUNTIME_PYTHON="vercel-runtime @ ${origin}/tarballs/${filename}"`
    )
  );
  assert.deepEqual(
    calls.fetch.map(call => call.url),
    [`${origin}/tarballs/vercel-runtime-wheel.json`]
  );
  assert.equal(calls.api.at(-1).method, 'current');
  assert.ok(
    calls.api
      .filter(call => call.method !== 'current')
      .every(call => call.per_page === 100)
  );
});

for (const body of [
  '## 📦 CLI Tarball Ready\nold instructions',
  '<!-- vercel-cli-tarball -->\nold instructions',
]) {
  test(`updates an existing bot comment: ${body.split('\n')[0]}`, async () => {
    const { run, calls } = harness({
      comments: [
        { id: 42, body, user: { login: 'github-actions[bot]', type: 'Bot' } },
      ],
    });
    await run();
    assert.equal(calls.writes.length, 1);
    assert.equal(calls.writes[0].method, 'update');
    assert.equal(calls.writes[0].comment_id, 42);
  });
}

test('never overwrites a human comment with a copied marker', async () => {
  const { run, calls } = harness({
    comments: [
      {
        id: 42,
        body: '<!-- vercel-cli-tarball -->',
        user: { login: 'person', type: 'User' },
      },
    ],
  });
  await run();
  assert.equal(calls.writes[0].method, 'create');
});

for (const current of [
  { ...pull, state: 'closed' },
  { ...pull, head: { sha: 'b'.repeat(40) } },
  { ...pull, title: 'Version Packages' },
  { ...pull, base: { repo: { full_name: 'vercel/vercel' } } },
  { ...pull, number: -1 },
]) {
  test(`skips non-current associated PR ${JSON.stringify(current)}`, async () => {
    const { run, calls } = harness({ pulls: [current] });
    await run();
    assert.equal(calls.writes.length, 0);
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.vercel.length, 0);
    assert.equal(calls.packages, 0);
  });
}

test('skips previews without any associated PR', async () => {
  const { run, calls } = harness({ pulls: [] });
  await run();
  assert.equal(calls.writes.length, 0);
  assert.equal(calls.fetch.length, 0);
});

test('selects the matching current PR rather than the first associated PR', async () => {
  const { run, calls } = harness({
    pulls: [{ ...pull, number: 3, head: { sha: 'b'.repeat(40) } }, pull],
  });
  await run();
  assert.equal(calls.writes[0].issue_number, 17);
});

for (const current of [
  { ...pull, head: { sha: 'b'.repeat(40) } },
  { ...pull, state: 'closed' },
  { ...pull, number: 99 },
]) {
  test(`rechecks PR before writing: ${JSON.stringify(current)}`, async () => {
    const { run, calls } = harness({ current });
    await run();
    assert.equal(calls.fetch.length, 1);
    assert.equal(calls.writes.length, 0);
  });
}

for (const context of [
  { eventName: 'pull_request' },
  { repo: { owner: 'vercel', repo: 'vercel' } },
  { repo: { owner: 'attacker', repo: 'vercel-internal' } },
]) {
  test(`rejects unsupported context ${JSON.stringify(context)}`, async () => {
    const { run, calls } = harness({ context });
    await run();
    assert.equal(calls.api.length, 0);
    assert.equal(calls.writes.length, 0);
  });
}

test('skips production deployments', async () => {
  const { run, calls } = harness({ payload: { environment: 'production' } });
  await run();
  assert.equal(calls.api.length, 0);
});

for (const payload of [
  { git: { sha: `${sha}\n` } },
  { git: { sha: '$(id)' } },
  { git: null },
  { url: `${origin}\nINJECTED=value` },
  { url: 'https://$(id).example.test' },
  { url: 'http://example.test' },
  { url: `${origin}/tarballs` },
]) {
  test(`rejects malformed payload before API or fetch: ${JSON.stringify(payload)}`, async () => {
    const { run, calls } = harness({ payload });
    await assert.rejects(run());
    assert.equal(calls.api.length, 0);
    assert.equal(calls.vercel.length, 0);
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.writes.length, 0);
  });
}

test("looks up the dispatched URL's deployment with the Vercel token", async () => {
  const { run, calls } = harness();
  await run();
  assert.equal(calls.vercel.length, 1);
  const [{ url, init }] = calls.vercel;
  assert.equal(
    url,
    'https://api.vercel.com/v13/deployments/vercel-preview.vercel.sh?teamId=team_nLlpyC6REAqxydlFKbrMDlud'
  );
  assert.deepEqual(init.headers, { authorization: 'Bearer token' });
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal instanceof AbortSignal);
});

for (const vercel of [
  { ...deployment, id: undefined },
  { ...deployment, id: 'other' },
  { ...deployment, projectId: 'prj_other' },
  { ...deployment, ownerId: 'team_other' },
  { ...deployment, readyState: 'BUILDING' },
  { ...deployment, readyState: 'ERROR' },
  { ...deployment, target: 'production' },
  { ...deployment, source: 'cli' },
  // A redeploy of a CLI upload keeps the upload's CLI-supplied commit meta.
  { ...deployment, source: 'redeploy', gitSource: undefined },
  { ...deployment, source: 'redeploy' },
  { ...deployment, source: 'api-trigger-git-deploy' },
  { ...deployment, source: undefined },
  { ...deployment, gitSource: undefined },
  { ...deployment, gitSource: null },
  { ...deployment, gitSource: { ...deployment.gitSource, type: 'gitlab' } },
  { ...deployment, gitSource: { ...deployment.gitSource, repoId: 1 } },
  { ...deployment, gitSource: { ...deployment.gitSource, repoId: undefined } },
  {
    ...deployment,
    gitSource: { ...deployment.gitSource, sha: 'b'.repeat(40) },
  },
  {
    ...deployment,
    meta: { ...deployment.meta, githubCommitSha: 'b'.repeat(40) },
  },
  { ...deployment, meta: undefined },
  { ...deployment, url: 'unrelated.example.test' },
  { ...deployment, url: 'vercel-preview.vercel.sh/tarballs' },
  { ...deployment, url: undefined },
  null,
]) {
  test(`requires a matching ready Git preview of the commit: ${JSON.stringify(vercel)}`, async () => {
    const { run, calls } = harness({ vercel });
    await assert.rejects(run(), /not a verified Vercel deployment/);
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.packages, 0);
    assert.equal(calls.writes.length, 0);
  });
}

test('rejects a CLI upload that claims the commit with forged meta', async () => {
  // What `vercel deploy` records: CLI-supplied commit meta, no `gitSource`.
  const { run, calls } = harness({
    vercel: {
      ...deployment,
      source: 'cli',
      gitSource: undefined,
      meta: { ...deployment.meta, githubCommitRef: 'fix-something' },
    },
  });
  await assert.rejects(run(), /not a verified Vercel deployment/);
  assert.equal(calls.writes.length, 0);
});

test('accepts the dispatched deployment when the resolve step returned another', async () => {
  for (const resolvedDeploymentId of ['dpl_newerRedeploy', '', undefined]) {
    const { run, calls } = harness({ resolvedDeploymentId });
    await run();
    assert.equal(calls.vercel.length, 1);
    assert.ok(calls.vercel[0].url.includes('/vercel-preview.vercel.sh?'));
    assert.equal(calls.writes.length, 1);
    assert.equal(
      calls.info.some(message => message.includes('dpl_newerRedeploy')),
      resolvedDeploymentId === 'dpl_newerRedeploy'
    );
  }
});

test('retries rate limits, server errors and network errors', async () => {
  const { run, calls } = harness({
    vercel: call =>
      [
        new Response('', { status: 429 }),
        new Error('socket hang up'),
        deployment,
      ][call - 1],
  });
  await run();
  assert.equal(calls.vercel.length, 3);
  assert.equal(calls.writes.length, 1);
});

for (const status of [503, 404, 403]) {
  test(`fails without posting when the lookup keeps failing: ${status}`, async () => {
    const { run, calls } = harness({
      vercel: () => new Response('', { status }),
    });
    await assert.rejects(
      run(),
      new RegExp(`lookup failed \\(HTTP ${status}\\)`)
    );
    assert.equal(calls.vercel.length, status >= 500 ? 3 : 1);
    assert.equal(calls.writes.length, 0);
  });
}

for (const [name, vercelToken] of [
  ['undefined', undefined],
  ['empty', ''],
  ['non-string', 42],
]) {
  test(`rejects a missing Vercel token before API calls: ${name}`, async () => {
    const { run, calls } = harness({ vercelToken });
    await assert.rejects(run());
    assert.equal(calls.api.length, 0);
    assert.equal(calls.vercel.length, 0);
    assert.equal(calls.writes.length, 0);
  });
}

test('never falls back to VERCEL_TOKEN from the environment', async () => {
  // CI runs these tests with a VERCEL_TOKEN set.
  const previous = process.env.VERCEL_TOKEN;
  process.env.VERCEL_TOKEN = 'ambient-token';
  try {
    const { run, calls } = harness({ vercelToken: undefined });
    await assert.rejects(run(), /Missing Vercel token/);
    assert.equal(calls.vercel.length, 0);
  } finally {
    if (previous === undefined) delete process.env.VERCEL_TOKEN;
    else process.env.VERCEL_TOKEN = previous;
  }
});

for (const filename of [
  'bad\n```\nid\n```',
  '../evil.whl',
  '$(id).whl',
  'valid.whl\n',
  null,
]) {
  test(`rejects unsafe wheel filename ${JSON.stringify(filename)}`, async () => {
    const { run, calls } = harness({
      response: new Response(JSON.stringify({ filename })),
    });
    await assert.rejects(run());
    assert.equal(calls.writes.length, 0);
  });
}

for (const options of [
  { response: new Response('not json') },
  { response: new Response('{}', { status: 500 }) },
  { response: new Response('', { status: 302 }) },
  { fetchError: true },
  { packages: [{ ...pkg, title: '`shell injection`' }] },
  { packages: [{ ...pkg, packageDir: '../other' }] },
]) {
  test(`fails without posting on bad metadata: ${JSON.stringify(options)}`, async () => {
    const { run, calls } = harness(options);
    await assert.rejects(run());
    assert.equal(calls.writes.length, 0);
  });
}

test('still posts CLI instructions when no wheel is available', async () => {
  const { run, calls } = harness({
    response: new Response('', { status: 404 }),
  });
  await run();
  assert.equal(calls.writes.length, 1);
  assert.ok(!calls.writes[0].body.includes('### Python'));
});

function readWorkflow() {
  return readFileSync(
    path.join(__dirname, '../.github/workflows/comment-cli-tarball.yml'),
    'utf8'
  ).replace(/\r\n/g, '\n');
}

test('workflow checks out only the trusted dispatch commit without persisted credentials', () => {
  const workflow = readWorkflow();
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}/);
  assert.ok(workflow.includes('persist-credentials: false'));
  assert.ok(!workflow.includes('ref: ${{ github.event.client_payload'));
  assert.ok(!workflow.includes('pull_request_target:'));
  assert.ok(!workflow.includes('pnpm install'));
  assert.ok(workflow.includes("require('./utils/comment-cli-tarball')"));
});

test('workflow grants only the permissions needed to comment on PRs', () => {
  const workflow = readWorkflow();
  // One workflow-level block, with no job-level overrides.
  assert.equal(workflow.match(/^ *permissions:/gm).length, 1);
  const block = workflow.match(/^permissions:\n((?: {2}.*\n)+)/m)?.[1];
  assert.ok(block, 'workflow must declare its permissions');
  const granted = Object.fromEntries(
    block
      .split('\n')
      .map(line => line.replace(/#.*/, '').trim())
      .filter(Boolean)
      .map(line => line.split(/:\s*/))
  );
  // Comments on PRs need pull-requests: write; issues: write only covers
  // comments on issues.
  assert.deepEqual(granted, {
    contents: 'read',
    'id-token': 'write',
    'pull-requests': 'write',
  });
});

test('workflow resolves the deployment with a pinned action and revokes the token', () => {
  const workflow = readWorkflow();
  assert.match(
    workflow,
    /uses: vercel\/workflow\/\.github\/actions\/resolve-vercel-deployment@[0-9a-f]{40}\n/
  );
  assert.ok(
    workflow.includes(
      'project-id: QmcQ2AGNAWeR6ZJCWAhqhbixxvWbgvsR2LMT4fzmTfY9SK'
    )
  );
  assert.match(
    workflow,
    /sha: \$\{\{ github\.event\.client_payload\.git\.sha \}\}/
  );
  assert.match(
    workflow,
    /branch: \$\{\{ github\.event\.client_payload\.git\.ref \}\}/
  );
  assert.ok(workflow.includes('environment: preview'));
  // The action picks the newest deployment of the commit, which can differ
  // from the dispatched one, so it must not block the comment step.
  const resolve = workflow.slice(
    workflow.indexOf('name: Resolve Vercel deployment'),
    workflow.indexOf('uses: vercel/workflow/')
  );
  assert.ok(resolve.includes('continue-on-error: true'));
  assert.match(
    workflow,
    /RESOLVED_DEPLOYMENT_ID: \$\{\{ steps\.deployment\.outputs\.deployment-id \}\}/
  );
  assert.ok(workflow.includes('vercelToken: process.env.VERCEL_TOKEN,'));
  const revoke = workflow.indexOf('name: Revoke Vercel token');
  assert.ok(revoke > workflow.indexOf('name: Comment PR'));
  assert.ok(
    workflow
      .slice(revoke)
      .includes("if: always() && steps.vercel-token.outputs.token != ''")
  );
});
