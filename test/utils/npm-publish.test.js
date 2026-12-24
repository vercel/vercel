const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { delimiter, join, resolve } = require('node:path');
const { promisify } = require('node:util');
const test = globalThis.test || require('node:test').test;
const execFileAsync = promisify(execFile);
const script = resolve(__dirname, '../../utils/npm-publish.sh');
const sha = 'a'.repeat(40);
const digest = bytes =>
  `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
const builderIntegrity = digest('saved builder bytes');
const integrity = createHash('sha512')
  .update('saved CLI bytes')
  .digest('base64');
const registryIntegrity = `sha512-${createHash('sha512')
  .update('different published CLI bytes')
  .digest('base64')}`;

// No registry access, workspace or dependency install. The publisher can only
// use saved bytes; every curl/npm invocation is recorded by local executables.
async function fixture(check) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'npm publish ')));
  const bin = join(root, 'bin');
  const payload = join(root, 'saved packages');
  try {
    await mkdir(bin);
    await mkdir(payload);
    await mkdir(join(root, 'utils'));
    await copyFile(script, join(root, 'utils/npm-publish.sh'));
    const manifest = {
      sourceSha: sha,
      packages: [
        {
          name: '@vercel/node',
          version: '1.0.0',
          tarball: 'node.tgz',
          integrity: builderIntegrity,
        },
        {
          name: 'vercel',
          version: '1.0.0',
          tarball: 'vercel.tgz',
          integrity: `sha512-${integrity}`,
        },
      ],
    };
    await writeFile(join(payload, 'node.tgz'), 'saved builder bytes');
    await writeFile(join(payload, 'vercel.tgz'), 'saved CLI bytes');
    const stub = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.FIXTURE_ROOT;
const config = JSON.parse(fs.readFileSync(path.join(root, 'mock.json')));
const tool = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const call = { tool, args, cwd: process.cwd(), pathKeys: Object.keys(process.env).filter(key => key.toLowerCase() === 'path') };
if (tool === 'npm' && args[0] === 'publish') call.bytes = fs.readFileSync(args[1], 'utf8');
fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(call) + '\\n');
if (tool === 'curl') {
  const url = new URL(args.at(-1));
  if (url.origin !== 'https://registry.npmjs.org') throw new Error('Unexpected registry');
  // The abbreviated packument npm install reads: lists every version, or
  // config.packuments[name] responses in turn ({ status, versions }).
  if (args.some(arg => arg.startsWith('Accept: application/vnd.npm.install-v1+json'))) {
    const name = decodeURIComponent(url.pathname.slice(1));
    if (name.includes('/') && !name.startsWith('@')) throw new Error('Unexpected packument');
    const file = path.join(root, 'counts.json');
    const counts = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
    const key = name + ' packument';
    const index = counts[key] || 0;
    counts[key] = index + 1;
    fs.writeFileSync(file, JSON.stringify(counts));
    const responses = config.packuments?.[name] || [{ versions: ['1.0.0'] }];
    const response = responses[Math.min(index, responses.length - 1)];
    const versions = Object.fromEntries((response.versions || []).map(v => [v, {}]));
    fs.writeFileSync(args[args.indexOf('--output') + 1], JSON.stringify({ name, versions }));
    process.stdout.write(String(response.status ?? 200));
    process.exit(0);
  }
  const [name, selector, extra] = url.pathname.slice(1).split('/').map(decodeURIComponent);
  if (extra || !selector || name.includes('tarball')) throw new Error('Unexpected download');
  const key = name + '@' + selector;
  const file = path.join(root, 'counts.json');
  const counts = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
  const index = counts[key] || 0;
  counts[key] = index + 1;
  fs.writeFileSync(file, JSON.stringify(counts));
  const responses = config.lookups?.[key] || [{ status: 404 }];
  const response = responses[Math.min(index, responses.length - 1)];
  const body = response.raw ?? JSON.stringify(response.body ?? { name, version: selector });
  fs.writeFileSync(args[args.indexOf('--output') + 1], body);
  process.stdout.write(String(response.status ?? 200));
  process.exit(response.exitCode || 0);
}
if (tool !== 'npm' || args[0] !== 'publish') throw new Error('Unexpected ' + tool + ' ' + args);
process.exit(config.publishExit || 0);
`;
    for (const tool of ['curl', 'npm', 'pnpm']) {
      await writeFile(join(bin, tool), stub);
      await chmod(join(bin, tool), 0o755);
    }
    const run = async (config = {}, env = {}, args = [payload]) => {
      await writeFile(join(payload, 'manifest.json'), JSON.stringify(manifest));
      await writeFile(join(root, 'mock.json'), JSON.stringify(config));
      const childEnv = {
        ...process.env,
        FIXTURE_ROOT: root,
        GITHUB_ENV: join(root, 'github-env'),
        NPM_PUBLISH_ONLY: '',
        NPM_PUBLISH_EXCLUDE: '',
        NPM_PUBLISH_RECEIPT: '',
        ...env,
      };
      // Windows treats PATH keys case-insensitively. Pass only one spelling to
      // Node's spawn, using the native delimiter before Git Bash imports PATH.
      const pathKeys = Object.keys(childEnv).filter(
        key => key.toLowerCase() === 'path'
      );
      const inheritedPath = childEnv.PATH ?? childEnv[pathKeys[0]] ?? '';
      for (const key of pathKeys) delete childEnv[key];
      childEnv.PATH = `${bin}${delimiter}${inheritedPath}`;
      return execFileAsync(
        'bash',
        [join(root, 'utils/npm-publish.sh'), ...args],
        { cwd: root, env: childEnv }
      );
    };
    const calls = async () =>
      (await readFile(join(root, 'calls.jsonl'), 'utf8').catch(() => ''))
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => {
          const call = JSON.parse(line);
          // Git Bash can pass native Windows paths with forward slashes.
          if (process.platform === 'win32') {
            call.cwd = resolve(call.cwd);
            if (call.tool === 'npm' && call.args[0] === 'publish') {
              call.args[1] = resolve(call.args[1]);
            }
          }
          return call;
        });
    await check({ root, payload, manifest, run, calls });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const onlyCli = { NPM_PUBLISH_ONLY: 'vercel' };
const notCli = { NPM_PUBLISH_EXCLUDE: 'vercel' };
const present = (version, distIntegrity, name = 'vercel') => ({
  status: 200,
  body: {
    name,
    version,
    ...(distIntegrity === undefined
      ? {}
      : { dist: { integrity: distIntegrity } }),
  },
});

test('a partial publish records only the packages confirmed before failure', async () => {
  await fixture(async ({ root, run }) => {
    const path = join(root, 'receipt.tsv');
    const env = { NPM_PUBLISH_RECEIPT: path };
    await writeFile(path, 'old run\n');
    await assert.rejects(
      run(
        { lookups: { 'vercel@1.0.0': [present('1.0.0', registryIntegrity)] } },
        env
      ),
      /different bytes/
    );
    assert.equal(
      await readFile(path, 'utf8'),
      `@vercel/node\t1.0.0\t${builderIntegrity}\n`
    );
    await assert.rejects(
      run({ publishExit: 1 }, env),
      /could not be confirmed/
    );
    assert.equal(await readFile(path, 'utf8'), '');
  });
});

test('a filtered retry records the matching version once, even after a failed write', async () => {
  await fixture(async ({ root, run }) => {
    const path = join(root, 'receipt.tsv');
    const env = { NPM_PUBLISH_RECEIPT: path, ...onlyCli };
    const match = present('1.0.0', `sha512-${integrity}`);
    for (const responses of [[{ status: 404 }, match], [match]]) {
      await run(
        { publishExit: 1, lookups: { 'vercel@1.0.0': responses } },
        env
      );
      assert.equal(
        await readFile(path, 'utf8'),
        `vercel\t1.0.0\tsha512-${integrity}\n`
      );
    }
  });
});

test('publishes saved bytes with scripts and retries disabled, CLI last', async () => {
  await fixture(async ({ root, payload, manifest, run, calls }) => {
    manifest.packages.reverse(); // vercel goes last whatever the manifest says.
    const { stdout } = await run({}, { NPM_CONFIG_TAG: 'unexpected-tag' });
    const all = await calls();
    const publishes = all.filter(call => call.tool === 'npm');
    // Only vercel waits on canary for manual promotion.
    assert.deepEqual(
      publishes.map(call => call.args),
      [
        ['node.tgz', 'latest'],
        ['vercel.tgz', 'canary'],
      ].map(([file, tag]) => [
        'publish',
        join(payload, file),
        '--ignore-scripts',
        '--fetch-retries=0',
        '--access',
        'public',
        '--registry=https://registry.npmjs.org',
        '--tag',
        tag,
      ])
    );
    assert.deepEqual(
      publishes.map(call => call.bytes),
      ['saved builder bytes', 'saved CLI bytes']
    );
    const physicalPayload = await realpath(payload);
    assert.ok(publishes.every(call => call.cwd === physicalPayload));
    assert.ok(all.every(call => ['npm', 'curl'].includes(call.tool)));
    assert.match(stdout, /Published 2 packages, skipped 0/);
    assert.equal(
      await readFile(join(root, '.vercel-cli-publish-integrity'), 'utf8'),
      `sha512-${integrity}\n`
    );
    assert.equal(
      await readFile(join(root, 'github-env'), 'utf8'),
      `VERCEL_CLI_PUBLISH_INTEGRITY=sha512-${integrity}\n`
    );
  });
});

test('after a partial publish and rebuild, a retry publishes only the missing original package', async () => {
  const { findSavedPayload } = await import('../../utils/verify-release.mjs');
  await fixture(async ({ root, payload, manifest, run, calls }) => {
    await assert.rejects(
      run({ lookups: { 'vercel@1.0.0': [{ status: 503 }] } }),
      /Registry lookup failed: vercel@1.0.0/
    );
    const published = async () =>
      (await calls())
        .filter(call => call.tool === 'npm')
        .map(call => call.bytes);
    assert.deepEqual(await published(), ['saved builder bytes']);
    const registry = {
      lookups: {
        '@vercel/node@1.0.0': [
          present('1.0.0', builderIntegrity, '@vercel/node'),
        ],
      },
    };

    // The rebuild has a valid manifest for the same versions but different bytes.
    const rebuilt = join(root, 'rebuilt');
    await mkdir(rebuilt);
    const packages = [];
    for (const pkg of manifest.packages) {
      const bytes = `rebuilt ${pkg.name}`;
      await writeFile(join(rebuilt, pkg.tarball), bytes);
      packages.push({ ...pkg, integrity: digest(bytes) });
    }
    await writeFile(
      join(rebuilt, 'manifest.json'),
      JSON.stringify({ ...manifest, packages })
    );
    await assert.rejects(
      run(registry, {}, [rebuilt]),
      /on npm with different bytes/
    );

    const responses = {
      'actions/runs/88/jobs?filter=all&per_page=100&page=1': {
        jobs: [
          {
            name: 'Copy release payloads from the preparation run',
            conclusion: 'success',
            run_attempt: 1,
          },
        ],
      },
      'actions/runs/88/artifacts?per_page=100&page=1': {
        artifacts: [
          {
            id: 601,
            name: 'release-payloads-attempt-1',
            expired: false,
            workflow_run: { id: 88 },
          },
        ],
      },
    };
    const id = await findSavedPayload({
      api: async path => responses[path],
      runId: 88,
      runAttempt: 2,
    });
    const { stdout } = await run(registry, {}, [
      id === 601 ? payload : rebuilt,
    ]);
    assert.match(stdout, /Published 1 packages, skipped 1/);
    assert.deepEqual(await published(), [
      'saved builder bytes',
      'saved CLI bytes',
    ]);
  });
});

test('publishes dependencies before native packages, and native packages before the CLI', async () => {
  await fixture(async ({ payload, manifest, run, calls }) => {
    const extra = [
      '@vercel/vc-native-darwin-arm64',
      '@vercel/vc-native',
      '@vercel/vc-native-linux-x64',
      '@vercel/cli-support',
      '@vercel/build-utils',
    ];
    const [node, vercel] = manifest.packages;
    manifest.packages = [
      vercel,
      ...extra.slice(0, 3).map(name => ({
        name,
        version: '1.0.0',
        tarball: `${name.split('/')[1]}.tgz`,
        integrity: digest(`saved ${name}`),
      })),
      node,
      ...extra.slice(3).map(name => ({
        name,
        version: '1.0.0',
        tarball: `${name.split('/')[1]}.tgz`,
        integrity: digest(`saved ${name}`),
      })),
    ];
    for (const name of extra) {
      await writeFile(
        join(payload, `${name.split('/')[1]}.tgz`),
        `saved ${name}`
      );
    }
    await run();
    const order = (await calls())
      .filter(call => call.tool === 'npm')
      .map(call => call.args[1].split(/[\\/]/).pop());
    // Manifest order within each group; a stop partway never leaves a native
    // binary on npm without the Builders it pins.
    assert.deepEqual(order, [
      'node.tgz',
      'build-utils.tgz',
      'cli-support.tgz',
      'vc-native-darwin-arm64.tgz',
      'vc-native-linux-x64.tgz',
      'vc-native.tgz',
      'vercel.tgz',
    ]);
  });
});

// Adds native platform packages to the saved inventory, before vercel.
async function addNativePackages(payload, manifest, names) {
  for (const name of names) {
    const tarball = `${name.split('/')[1]}.tgz`;
    manifest.packages.unshift({
      name,
      version: '1.0.0',
      tarball,
      integrity: digest(`saved ${name}`),
    });
    await writeFile(join(payload, tarball), `saved ${name}`);
  }
}

// The Accept header npm install (pacote) sends for the abbreviated packument.
const npmInstallAccept =
  'Accept: application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*';

const packumentCalls = calls =>
  calls.filter(
    call => call.tool === 'curl' && call.args.includes(npmInstallAccept)
  );

test('publishes the CLI only once npm install resolves every native package', async () => {
  await fixture(async ({ payload, manifest, run, calls }) => {
    const natives = [
      '@vercel/vc-native-darwin-arm64',
      '@vercel/vc-native-linux-x64',
    ];
    await addNativePackages(payload, manifest, natives);
    const { stdout } = await run(
      {
        // npm serves linux-x64 to npm install on the third look.
        packuments: {
          '@vercel/vc-native-linux-x64': [
            { versions: [] },
            { status: 404 },
            { versions: ['1.0.0'] },
          ],
        },
      },
      { NPM_PUBLISH_WAIT_INTERVAL: '0' }
    );
    const all = await calls();
    const lookups = packumentCalls(all).map(call =>
      decodeURIComponent(new URL(call.args.at(-1)).pathname.slice(1))
    );
    assert.deepEqual(lookups.sort(), [
      natives[0],
      natives[1],
      natives[1],
      natives[1],
    ]);
    const vercelPublish = all.findIndex(
      call => call.tool === 'npm' && call.args[1].endsWith('vercel.tgz')
    );
    const lastLookup = all.findLastIndex(
      call => packumentCalls([call]).length === 1
    );
    assert.ok(vercelPublish > lastLookup, 'vercel publishes after the wait');
    // The URL npm install fetches, so the lookup reads the same CDN entry.
    assert.deepEqual(
      [...new Set(packumentCalls(all).map(call => call.args.at(-1)))].sort(),
      [
        'https://registry.npmjs.org/@vercel%2fvc-native-darwin-arm64',
        'https://registry.npmjs.org/@vercel%2fvc-native-linux-x64',
      ]
    );
    assert.match(
      stdout,
      /waiting: npm install can't resolve @vercel\/vc-native-linux-x64@1\.0\.0 yet \(attempt 1 of 60\)/
    );
    assert.match(stdout, /Published 4 packages, skipped 0/);
  });
});

test('does not publish the CLI when npm install never resolves a native package', async () => {
  await fixture(async ({ root, payload, manifest, run, calls }) => {
    await addNativePackages(payload, manifest, ['@vercel/vc-native-linux-x64']);
    await assert.rejects(
      run(
        { packuments: { '@vercel/vc-native-linux-x64': [{ versions: [] }] } },
        { NPM_PUBLISH_WAIT_ATTEMPTS: '2', NPM_PUBLISH_WAIT_INTERVAL: '0' }
      ),
      error =>
        /Timed out waiting for npm install to resolve @vercel\/vc-native-linux-x64@1\.0\.0; vercel is not published/.test(
          error.stderr
        )
    );
    const all = await calls();
    assert.equal(packumentCalls(all).length, 2);
    assert.deepEqual(
      all
        .filter(call => call.tool === 'npm')
        .map(call => call.args[1].split(/[\\/]/).pop()),
      ['node.tgz', 'vc-native-linux-x64.tgz']
    );
    await assert.rejects(
      readFile(join(root, '.vercel-cli-publish-integrity'), 'utf8')
    );
  });
});

test('does not wait for a native package the resume leaves unpublished', async () => {
  await fixture(async ({ payload, manifest, run, calls }) => {
    await addNativePackages(payload, manifest, [
      '@vercel/vc-native-linux-arm64',
      '@vercel/vc-native-linux-x64',
    ]);
    const { stdout } = await run(
      // linux-arm64 is never on npm: waiting for it would time out.
      { packuments: { '@vercel/vc-native-linux-arm64': [{ versions: [] }] } },
      {
        NPM_PUBLISH_EXCLUDE: '@vercel/vc-native-linux-arm64',
        NPM_PUBLISH_WAIT_ATTEMPTS: '2',
        NPM_PUBLISH_WAIT_INTERVAL: '0',
      }
    );
    const all = await calls();
    assert.deepEqual(
      packumentCalls(all).map(call => call.args.at(-1)),
      ['https://registry.npmjs.org/@vercel%2fvc-native-linux-x64']
    );
    assert.match(
      stdout,
      /not waiting: @vercel\/vc-native-linux-arm64@1\.0\.0 \(excluded by NPM_PUBLISH_EXCLUDE\)/
    );
    assert.deepEqual(
      all
        .filter(call => call.tool === 'npm')
        .map(call => call.args[1].split(/[\\/]/).pop()),
      ['node.tgz', 'vc-native-linux-x64.tgz', 'vercel.tgz']
    );
  });
});

for (const [label, env] of [
  ['zero attempts', { NPM_PUBLISH_WAIT_ATTEMPTS: '0' }],
  ['a fractional interval', { NPM_PUBLISH_WAIT_INTERVAL: '1.5' }],
]) {
  test(`rejects ${label} for the native package wait`, async () => {
    await fixture(async ({ run, calls }) => {
      await assert.rejects(run({}, env), error => error.code === 2);
      assert.deepEqual(await calls(), []);
    });
  });
}

for (const retryKey of [
  'NPM_CONFIG_FETCH_RETRIES',
  'npm_config_fetch_retries',
]) {
  test(`fixture deduplicates PATH and retains the CLI retry override with ${retryKey}`, async () => {
    await fixture(async ({ run, calls, root, payload }) => {
      const inheritedPath =
        Object.entries(process.env).find(
          ([key]) => key.toLowerCase() === 'path'
        )?.[1] ?? '';
      await run(
        {},
        {
          ...onlyCli,
          PATH: inheritedPath,
          Path: join(root, 'not-a-bin'),
          [retryKey]: '9',
        }
      );
      const all = await calls();
      for (const call of all) assert.deepEqual(call.pathKeys, ['PATH']);
      const [publish] = all.filter(call => call.tool === 'npm');
      assert.equal(publish.args[1], join(payload, 'vercel.tgz'));
      assert.ok(publish.args.includes('--fetch-retries=0'));
    });
  });
}

for (const [env, expected, lookups] of [
  [{ NPM_PUBLISH_EXCLUDE: 'vercel' }, 'node.tgz', 2],
  [onlyCli, 'vercel.tgz', 1],
]) {
  test(`preserves release phase filtering: ${JSON.stringify(env)}`, async () => {
    await fixture(async ({ run, calls, payload }) => {
      await run({}, env);
      assert.deepEqual(
        (await calls())
          .filter(call => call.tool === 'npm')
          .map(call => call.args[1]),
        [join(payload, expected)]
      );
      assert.equal(
        (await calls()).filter(call => call.tool === 'curl').length,
        lookups
      );
    });
  });
}

for (const recovered of [false, true]) {
  const label = recovered
    ? 'a failed publish that landed'
    : 'an existing version';

  test(`treats ${label} with the saved CLI bytes as this release`, async () => {
    await fixture(async ({ run, calls, root }) => {
      const metadata = present('1.0.0', `sha512-${integrity}`);
      await run(
        {
          publishExit: recovered ? 1 : 0,
          lookups: {
            'vercel@1.0.0': recovered
              ? [{ status: 404 }, metadata]
              : [metadata],
          },
        },
        onlyCli
      );
      assert.deepEqual(
        (await calls()).map(call => call.tool),
        recovered ? ['curl', 'npm', 'curl'] : ['curl']
      );
      // Recorded, so native acceptance and release notes still run.
      assert.equal(
        await readFile(join(root, '.vercel-cli-publish-integrity'), 'utf8'),
        `sha512-${integrity}\n`
      );
    });
  });

  test(`fails on ${label} with different CLI bytes`, async () => {
    await fixture(async ({ run, root }) => {
      const file = join(root, '.vercel-cli-publish-integrity');
      await writeFile(file, 'stale\n');
      const metadata = present('1.0.0', registryIntegrity);
      await assert.rejects(
        run(
          {
            publishExit: recovered ? 1 : 0,
            lookups: {
              'vercel@1.0.0': recovered
                ? [{ status: 404 }, metadata]
                : [metadata],
            },
          },
          onlyCli
        ),
        error => {
          assert.match(error.stderr, /on npm with different bytes/);
          return true;
        }
      );
      assert.equal(await readFile(file, 'utf8'), 'stale\n');
      await assert.rejects(readFile(join(root, 'github-env')), {
        code: 'ENOENT',
      });
    });
  });
}

test('successful CLI publish records saved integrity without reading latest', async () => {
  await fixture(async ({ run, calls, root }) => {
    await run(
      { lookups: { 'vercel@latest': [present('0.9.0', registryIntegrity)] } },
      onlyCli
    );
    assert.deepEqual(
      (await calls()).map(call => call.tool),
      ['curl', 'npm']
    );
    assert.equal(
      await readFile(join(root, '.vercel-cli-publish-integrity'), 'utf8'),
      `sha512-${integrity}\n`
    );
    assert.equal(
      await readFile(join(root, 'github-env'), 'utf8'),
      `VERCEL_CLI_PUBLISH_INTEGRITY=sha512-${integrity}\n`
    );
  });
});

for (const response of [
  { status: 401 },
  { status: 403 },
  { status: 429 },
  { status: 500 },
  { status: 302 },
  { status: 0, exitCode: 7 },
  { status: 404, exitCode: 22 },
  { status: 200, raw: 'not JSON' },
  present('9.9.9'),
]) {
  test(`lookup failure never means absent: ${JSON.stringify(response)}`, async () => {
    await fixture(async ({ run, calls }) => {
      await assert.rejects(
        run({ lookups: { 'vercel@1.0.0': [response] } }, onlyCli),
        error => {
          assert.notEqual(error.code, 0);
          assert.match(
            error.stderr,
            /Registry lookup failed|Invalid registry metadata/
          );
          return true;
        }
      );
      assert.equal((await calls()).length, 1);
    });
  });
}

for (const response of [
  { status: 503 },
  { status: 0, exitCode: 7 },
  present('not-semver', undefined, '@vercel/node'),
  present('', undefined, '@vercel/node'),
]) {
  test(`latest lookup fails closed: ${JSON.stringify(response)}`, async () => {
    await fixture(async ({ run, calls }) => {
      await assert.rejects(
        run({ lookups: { '@vercel/node@latest': [response] } }, notCli)
      );
      assert.ok((await calls()).every(call => call.tool === 'curl'));
    });
  });
}

for (const [candidate, latest, tag] of [
  ['1.0.0', '2.0.0', `release-${sha}`],
  ['1.0.0', '1.0.0', 'latest'],
  ['10.0.0', '9.0.0', 'latest'],
  ['1.10.0', '1.9.0', 'latest'],
  ['1.0.0', '1.0.0-rc.1', 'latest'],
  ['1.0.0+candidate', '1.0.0+latest', 'latest'],
  ['1.0.0-rc.1', '0.9.0', 'canary'],
  ['2.0.0-beta.1+build', '1.0.0', 'canary'],
]) {
  test(`non-CLI ${candidate} with latest ${latest} uses ${tag}`, async () => {
    await fixture(async ({ manifest, run, calls }) => {
      manifest.packages[0].version = candidate;
      await run(
        {
          lookups: {
            '@vercel/node@latest': [present(latest, undefined, '@vercel/node')],
          },
        },
        notCli
      );
      const [publish] = (await calls()).filter(call => call.tool === 'npm');
      assert.equal(publish.args.at(-1), tag);
    });
  });
}

for (const version of ['1.0.0', '2.0.0-beta.1']) {
  test(`vercel ${version} waits on canary without reading latest`, async () => {
    await fixture(async ({ manifest, run, calls }) => {
      manifest.packages[1].version = version;
      await run({}, onlyCli);
      const all = await calls();
      assert.ok(!all.some(call => call.args.at(-1)?.endsWith('/latest')));
      const [publish] = all.filter(call => call.tool === 'npm');
      assert.equal(publish.args.at(-1), 'canary');
    });
  });
}

test('snapshot mode publishes every package with the snapshot tag without reading latest', async () => {
  await fixture(async ({ manifest, run, calls }) => {
    manifest.packages[0].version = '1.0.0-snapshot-0123456789ab';
    manifest.packages[1].version = '1.0.0-snapshot-0123456789ab';
    await run({}, { NPM_PUBLISH_TAG: 'snapshot' });
    const all = await calls();
    assert.ok(!all.some(call => call.args.at(-1)?.endsWith('/latest')));
    const publishes = all.filter(call => call.tool === 'npm');
    assert.equal(publishes.length, 2);
    for (const publish of publishes)
      assert.equal(publish.args.at(-1), 'snapshot');
  });
});

for (const [label, env, version] of [
  ['a real version in snapshot mode', { NPM_PUBLISH_TAG: 'snapshot' }, '1.0.0'],
  [
    'an unsupported forced tag',
    { NPM_PUBLISH_TAG: 'latest' },
    '1.0.0-snapshot-0123456789ab',
  ],
]) {
  test(`refuses ${label} before registry operations`, async () => {
    await fixture(async ({ manifest, run, calls }) => {
      manifest.packages[0].version = version;
      manifest.packages[1].version = version;
      await assert.rejects(run({}, env));
      assert.deepEqual(await calls(), []);
    });
  });
}

for (const recovered of [false, true]) {
  const label = recovered ? 'after a failed write' : 'on a retry';
  for (const [description, actual] of [
    ['matching', builderIntegrity],
    ['different', registryIntegrity],
    ['missing', undefined],
  ]) {
    test(`checks a ${description} library hash ${label}`, async () => {
      await fixture(async ({ run, calls, root }) => {
        const metadata = present('1.0.0', actual, '@vercel/node');
        const result = run(
          {
            publishExit: recovered ? 1 : 0,
            lookups: {
              '@vercel/node@1.0.0': recovered
                ? [{ status: 404 }, metadata]
                : [metadata],
            },
          },
          notCli
        );
        if (actual === builderIntegrity) {
          assert.match((await result).stdout, /skip: @vercel\/node/);
        } else {
          await assert.rejects(result, error => {
            assert.match(error.stderr, /on npm with different bytes/);
            return true;
          });
        }
        assert.deepEqual(
          (await calls()).map(call => call.tool),
          recovered ? ['curl', 'curl', 'npm', 'curl'] : ['curl']
        );
        await assert.rejects(
          readFile(join(root, '.vercel-cli-publish-integrity')),
          { code: 'ENOENT' }
        );
        await assert.rejects(readFile(join(root, 'github-env')), {
          code: 'ENOENT',
        });
      });
    });
  }
}

test('checks the last tarball before the first write, even on a filtered retry', async () => {
  await fixture(async ({ payload, run, calls }) => {
    await writeFile(join(payload, 'vercel.tgz'), 'changed CLI bytes');
    await assert.rejects(run({}, notCli), error => {
      assert.match(
        error.stderr,
        /Saved tarball hash mismatch for vercel@1.0.0/
      );
      return true;
    });
    assert.deepEqual(await calls(), []);
  });
});

test('stops before the launcher if npm has a different native package', async () => {
  await fixture(async ({ manifest, payload, run, calls }) => {
    const name = '@vercel/vc-native-linux-x64';
    await addNativePackages(payload, manifest, [name]);
    await assert.rejects(
      run(
        {
          lookups: {
            [name + '@1.0.0']: [present('1.0.0', registryIntegrity, name)],
          },
        },
        { NPM_PUBLISH_EXCLUDE: '@vercel/node' }
      ),
      /on npm with different bytes/
    );
    assert.deepEqual(
      (await calls()).map(call => call.tool),
      ['curl']
    );
  });
});

test('rejects a symlink to a saved tarball before making a registry request', async () => {
  await fixture(async ({ manifest, payload, run, calls }) => {
    await symlink(join(payload, 'node.tgz'), join(payload, 'link.tgz'), 'file');
    manifest.packages[0].tarball = 'link.tgz';
    await assert.rejects(run(), /Expected a regular tarball/);
    assert.deepEqual(await calls(), []);
  });
});

for (const response of [
  { status: 404 },
  { status: 503 },
  { status: 0, exitCode: 7 },
]) {
  test(`failed publish does not retry after readback ${JSON.stringify(response)}`, async () => {
    await fixture(async ({ run, calls, root }) => {
      await assert.rejects(
        run(
          {
            publishExit: 1,
            lookups: {
              'vercel@1.0.0': [{ status: 404 }, response],
            },
          },
          onlyCli
        ),
        error => {
          assert.match(error.stderr, /exact version could not be confirmed/);
          return true;
        }
      );
      assert.deepEqual(
        (await calls()).map(call => call.tool),
        ['curl', 'npm', 'curl']
      );
      await assert.rejects(
        readFile(join(root, '.vercel-cli-publish-integrity')),
        { code: 'ENOENT' }
      );
    });
  });
}

test('empty inventory performs no registry operations', async () => {
  await fixture(async ({ manifest, run, calls }) => {
    manifest.packages = [];
    assert.match((await run()).stdout, /No publishable packages/);
    assert.deepEqual(await calls(), []);
  });
});

test('requires a saved directory instead of falling back to the workspace', async () => {
  await fixture(async ({ run, calls }) => {
    await assert.rejects(run({}, {}, []), { code: 2 });
    assert.deepEqual(await calls(), []);
  });
});

for (const [label, mutate] of [
  [
    'source ref',
    m => {
      m.sourceSha = 'main';
    },
  ],
  [
    'duplicate row',
    m => {
      m.packages.push(m.packages[0]);
    },
  ],
  [
    'escaped tarball',
    m => {
      m.packages[0].tarball = '../node.tgz';
    },
  ],
  [
    'missing tarball',
    m => {
      m.packages[1].tarball = 'missing.tgz';
    },
  ],
  [
    'missing library integrity',
    m => {
      delete m.packages[0].integrity;
    },
  ],
  [
    'duplicate tarball',
    m => {
      m.packages[0].tarball = m.packages[1].tarball;
    },
  ],
  [
    'missing CLI integrity',
    m => {
      delete m.packages[1].integrity;
    },
  ],
]) {
  test(`rejects ${label} before registry operations`, async () => {
    await fixture(async ({ manifest, run, calls }) => {
      mutate(manifest);
      await assert.rejects(run());
      assert.deepEqual(await calls(), []);
    });
  });
}
