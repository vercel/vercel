// biome-ignore-all lint/suspicious/noTemplateCurlyInString: GitHub Actions expressions are literal workflow contracts, not JS interpolation.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = globalThis.test || require('node:test').test;
const read = file => readFileSync(join(__dirname, '../..', file), 'utf8');
const release = read('.github/workflows/release.yml');
const binaries = read('.github/workflows/candidate-binaries.yml');
const native = read('.github/workflows/native-binaries.yml');

function section(source, key, indent) {
  const lines = source.split('\n');
  const header = `${' '.repeat(indent)}${key}:`;
  const start = lines.indexOf(header);
  assert.notEqual(start, -1, `Missing ${header}`);
  let end = start + 1;
  while (
    end < lines.length &&
    (!lines[end].trim() ||
      lines[end].length - lines[end].trimStart().length > indent)
  )
    end++;
  return lines.slice(start + 1, end).join('\n');
}
const job = (source, name) => section(section(source, 'jobs', 0), name, 2);

const preparation = read('.github/workflows/version-packages.yml');

test('release selects H and copies the payloads its preparation run built', () => {
  const select = job(release, 'select');
  assert.match(select, /run: node utils\/verify-release\.mjs/);
  assert.match(select, /actions: read/);
  for (const output of ['preparation-run', 'payload-id', 'saved-payload-id']) {
    assert.match(
      select,
      new RegExp(
        `${output}: \\$\\{\\{ steps\\.select\\.outputs\\.${output} \\}\\}`
      )
    );
  }
  const fetch = job(release, 'fetch');
  assert.match(
    fetch,
    /artifact-ids: \$\{\{ needs\.select\.outputs\.payload-id \}\}/
  );
  assert.match(
    fetch,
    /run-id: \$\{\{ needs\.select\.outputs\.preparation-run \}\}/
  );
  assert.match(
    fetch,
    /name: release-payloads-attempt-\$\{\{ github\.run_attempt \}\}/
  );
  assert.doesNotMatch(fetch, /secrets\.|environment:|id-token:|: write\b/);
  for (const name of ['publish', 'finish']) {
    assert.match(
      job(release, name),
      /artifact-ids: \$\{\{ needs\.fetch\.outputs\.payload-id \}\}/
    );
  }
  // Release never rebuilds: no build, assemble or smoke jobs here.
  assert.doesNotMatch(
    section(release, 'jobs', 0),
    /candidate-(?:packages|binaries)\.yml|release-payloads\.mjs|native-binaries\.yml/
  );
});

test('a rerun uses the saved artifact ID instead of copying the preparation files again', () => {
  const fetch = job(release, 'fetch');
  // The selector uses the job names in the run history.
  assert.match(
    fetch,
    /^ {4}name: Copy release payloads from the preparation run$/m
  );
  assert.match(job(release, 'publish'), /^ {4}name: Publish saved packages$/m);
  assert.ok(
    fetch.includes(
      'payload-id: ${{ needs.select.outputs.saved-payload-id || steps.save.outputs.artifact-id }}'
    )
  );
  for (const action of ['download-artifact', 'upload-artifact']) {
    const step = fetch
      .split('\n      - ')
      .find(part => part.includes(`uses: actions/${action}@`));
    assert.ok(
      step?.includes("if: needs.select.outputs.saved-payload-id == ''"),
      action
    );
  }
  assert.match(fetch, /overwrite: false/);
  for (const name of ['publish', 'finish', 'promote']) {
    assert.ok(job(release, name).includes('run-id: ${{ github.run_id }}'));
  }
});

test('preparation builds exact H with no remote cache and OIDC only for Windows signing', () => {
  for (const name of ['build-packages', 'build-binaries']) {
    assert.match(
      job(preparation, name),
      /ref: \$\{\{ needs\.version\.outputs\.candidateSha \}\}/
    );
  }
  assert.doesNotMatch(job(preparation, 'build-packages'), /id-token/);
  assert.match(job(preparation, 'build-binaries'), /id-token: write/);
  const packages = read('.github/workflows/candidate-packages.yml');
  // PR jobs write the shared Turborepo cache; release builds must not read it.
  for (const workflow of [binaries, packages]) {
    assert.match(workflow, /TURBO_CACHE: 'local:rw'/);
    assert.doesNotMatch(
      workflow,
      /remote-cache|setup-turborepo-remote-cache|TURBO_TEAM/
    );
  }
  assert.doesNotMatch(packages, /id-token/);
  assert.doesNotMatch(job(binaries, 'build'), /id-token/);
  assert.match(job(binaries, 'sign-windows'), /id-token: write/);
});

test('preparation signs macOS binaries immediately', () => {
  const caller = job(preparation, 'build-binaries');
  for (const secret of [
    'APPLE_API_KEY',
    'APPLE_CERT_DATA',
    'APPLE_CERT_PASSWORD',
  ])
    assert.match(
      caller,
      new RegExp(`${secret}: \\$\\{\\{ secrets\\.${secret} \\}\\}`)
    );
  assert.match(
    binaries,
    /environment: \$\{\{ matrix\.sign && 'code-signing' \|\| fromJSON\('null'\) \}\}/
  );
  assert.match(binaries, /if: matrix\.sign/);
  assert.match(binaries, /rcodesign notary-submit/);
});

test('preparation signs Windows binaries before archiving them, and requires it', () => {
  const build = job(binaries, 'build');
  const sign = job(binaries, 'sign-windows');
  const pack = job(binaries, 'package-windows');
  const prefix = "${{ inputs.snapshot && 'snapshot-' || '' }}";
  const names = source =>
    [...source.matchAll(/^ {10}name: (.+)$/gm)].map(([, name]) => name);
  const order = (source, stepNames) => {
    const indices = stepNames.map(name => source.indexOf(`- name: ${name}\n`));
    assert.ok(indices.every(index => index !== -1));
    assert.deepEqual(
      indices,
      [...indices].sort((a, b) => a - b)
    );
  };

  assert.match(sign, /needs: build/);
  assert.match(sign, /environment: code-signing/);
  assert.match(sign, /runs-on: windows-2022/);
  assert.match(
    sign,
    /AZURE_SIGNING_PROFILE: \$\{\{ vars\.AZURE_SIGNING_PROFILE \}\}/
  );
  assert.match(
    sign,
    /for name in AZURE_CLIENT_ID AZURE_TENANT_ID AZURE_SUBSCRIPTION_ID AZURE_SIGNING_PROFILE; do/
  );
  assert.doesNotMatch(sign, /secrets\./);
  // The job holding the signing identity runs no code from H.
  assert.doesNotMatch(
    sign,
    /actions\/checkout|setup-node|\bnode |\bpnpm |smoke-test|archive-candidate/
  );
  order(sign, [
    'Require Azure signing configuration',
    'Download unsigned Windows binaries',
    'Azure login',
    'Sign Windows binaries',
    'Upload signed Windows binaries',
  ]);

  // Signing is required: nothing in signing or packaging may fail softly, and
  // packaging never falls back to the unsigned build.
  assert.doesNotMatch(
    sign + pack,
    /continue-on-error|outputs\.signed|::warning::/
  );
  assert.match(sign, /echo "::error::\$name variable is not set/);
  assert.match(pack, /needs: \[build, sign-windows\]\n {4}runs-on: /);
  assert.doesNotMatch(pack, /unsigned-windows-binary|if: /);
  for (const check of [
    "$sig.Status -ne 'Valid'",
    "$sig.SignatureType -ne 'Authenticode'",
    `$signer -notmatch '(^|, )CN="Vercel, Inc\\."(,|$)'`,
    `$signer -notmatch '(^|, )O="Vercel, Inc\\."(,|$)'`,
    '-not $sig.TimeStamperCertificate',
  ]) {
    assert.ok(pack.includes(check), check);
  }
  assert.doesNotMatch(
    pack,
    /environment:|id-token|permissions:|secrets\.|vars\./
  );
  order(pack, [
    'Select source commit',
    'Download signed Windows binaries',
    'Select latest signing attempt',
    'Verify signatures',
    'Smoke test x64 binary',
    'Archive Windows binaries with checksum and build metadata',
    'Upload arm64 candidate artifact',
    'Upload x64 candidate artifact',
  ]);
  assert.match(pack, /SOURCE_SHA: \$\{\{ steps\.source\.outputs\.sha \}\}/);

  // Release and snapshot builds share one run, so every name is prefixed.
  assert.deepEqual(names(pack).slice(-2), [
    `${prefix}candidate-binary-\${{ inputs.ref }}-vercel-windows-arm64-attempt-\${{ github.run_attempt }}`,
    `${prefix}candidate-binary-\${{ inputs.ref }}-vercel-windows-x64-attempt-\${{ github.run_attempt }}`,
  ]);
  for (const name of [
    ...names(sign),
    ...names(pack),
    ...names(build).filter(name => name.includes('windows')),
  ]) {
    assert.ok(name.startsWith(prefix), name);
  }
  for (const source of [build, sign]) {
    assert.doesNotMatch(source, /retention-days: [1-9]\n/);
  }

  // Windows build rows only hand off unsigned binaries; they never upload candidates.
  assert.match(build, /unsigned-windows-binary-/);
  for (const name of [
    'Archive binary with checksum and build metadata',
    'Upload candidate artifact',
  ]) {
    assert.match(
      build,
      new RegExp(`- name: ${name}\\n {8}if: runner\\.os != 'Windows'\\n`)
    );
  }
});

test('preparation native Builder checks have no signing or registry credentials', () => {
  const caller = job(preparation, 'native-builder-check');
  assert.match(caller, /uses: \.\/\.github\/workflows\/native-binaries\.yml/);
  assert.match(
    caller,
    /payload-id: \$\{\{ needs\.assemble\.outputs\.payload-id \}\}/
  );
  assert.doesNotMatch(
    caller + native,
    /secrets[.:]|environment:|id-token:|: write\b/
  );
  // Binaries are smoke-tested where they are built, not again after assembly.
  assert.match(binaries, /smoke-test-binary\.mjs/);
  assert.doesNotMatch(native, /smoke-test-binary\.mjs/);
  assert.match(native, /test-native-builders\.mjs/);
});

test('publishing keeps release.yml and environment release', () => {
  const publish = job(release, 'publish');
  assert.match(publish, /environment: release/);
  assert.match(publish, /id-token: write/);
  assert.match(publish, /node python\/publish\.mjs --artifacts/);
  assert.match(publish, /bash utils\/npm-publish\.sh/);
  assert.doesNotMatch(release, /changesets\/action|createCommitStatus/);
  // Only the snapshot jobs post a status, and only the informational
  // `Snapshot ready` context; release jobs never write commit statuses.
  const jobs = section(release, 'jobs', 0);
  const names = [...jobs.matchAll(/^ {2}([\w-]+):$/gm)].map(([, name]) => name);
  const posting = names.filter(name => /\/statuses\b/.test(job(release, name)));
  assert.deepEqual(posting, ['snapshot', 'snapshot-status']);
  for (const name of posting) {
    const contexts = [...job(release, name).matchAll(/context='([^']+)'/g)].map(
      ([, context]) => context
    );
    assert.ok(contexts.length > 0);
    assert.deepEqual([...new Set(contexts)], ['Snapshot ready']);
  }
});

// RELEASE_NEXT_STEP in utils/release-failure-slack.mjs tells people this in
// Slack; update it if this behavior changes.
test('vercel waits on canary until native acceptance passes, then promotes', () => {
  assert.match(read('utils/npm-publish.sh'), /tag=canary/);
  assert.doesNotMatch(section(release, 'on', 0), /workflow_dispatch:/);
  const promote = job(release, 'promote');
  // Only after a merge, once acceptance and finish pass.
  assert.match(
    promote,
    /github\.event_name == 'push' &&\n {6}needs\.native-acceptance\.result == 'success' && needs\.finish\.result == 'success'/
  );
  assert.doesNotMatch(promote, /inputs\./);
  assert.match(
    promote,
    /artifact-ids: \$\{\{ needs\.fetch\.outputs\.payload-id \}\}/
  );
  assert.match(promote, /environment: release/);
  assert.match(promote, /id-token: write/);
  assert.match(
    promote,
    /run: node utils\/promote-release\.mjs "\$RUNNER_TEMP\/release"/
  );
  assert.match(promote, /node utils\/publish-cli-release-notes\.mjs/);
  assert.doesNotMatch(job(release, 'finish'), /publish-cli-release-notes/);
  assert.match(job(release, 'select'), /if: github\.event_name == 'push'/);
});

test('a successful Prepare Release run publishes its snapshot to npm @snapshot', () => {
  const on = section(release, 'on', 0);
  assert.match(
    on,
    /workflow_run:\n(?: {4}# zizmor: .*\n)? {4}workflows: \[Prepare Release\]\n {4}types: \[completed\]/
  );
  const snapshot = job(release, 'snapshot');
  for (const guard of [
    "github.event_name == 'workflow_run'",
    "github.event.workflow_run.conclusion == 'success'",
    "github.event.workflow_run.event == 'workflow_dispatch'",
    "github.event.workflow_run.head_branch == 'main'",
    "github.event.workflow_run.path == '.github/workflows/version-packages.yml'",
    'github.event.workflow_run.head_repository.full_name == github.repository',
  ])
    assert.ok(snapshot.includes(guard), guard);
  // Same trusted-publisher identity as the real release; no dist-tag changes.
  assert.match(snapshot, /environment: release/);
  assert.match(snapshot, /id-token: write/);
  assert.match(
    snapshot,
    /\^snapshot-release-payloads-\[a-f0-9\]\{40\}-attempt-/
  );
  assert.match(snapshot, /NPM_PUBLISH_TAG: snapshot/);
  assert.match(
    snapshot,
    /bash utils\/npm-publish\.sh "\$RUNNER_TEMP\/snapshot\/npm"/
  );
  assert.doesNotMatch(
    snapshot,
    /dist-tag|python\/publish|finalize-release|promote-release/
  );

  const acceptance = job(release, 'snapshot-acceptance');
  assert.match(acceptance, /needs: snapshot/);
  assert.match(
    acceptance,
    /uses: \.\/\.github\/workflows\/test-native-npm-release\.yml/
  );
  assert.match(
    acceptance,
    /version: \$\{\{ needs\.snapshot\.outputs\.cli-version \}\}/
  );
  // Fresh installs and `vercel upgrade` are checked before the version PR
  // merges, never after publication to latest, where they'd block tagging.
  assert.match(acceptance, /install-and-upgrade: true/);
  assert.doesNotMatch(job(release, 'native-acceptance'), /install-and-upgrade/);
  const nativeRelease = read('.github/workflows/test-native-npm-release.yml');
  for (const name of ['install', 'upgrade']) {
    assert.match(
      job(nativeRelease, name),
      /^ {4}if: inputs\.install-and-upgrade$/m,
      name
    );
  }
  // Snapshot runs never select, publish or promote the real release.
  assert.match(job(release, 'select'), /if: github\.event_name == 'push'/);
});

test('the snapshot result is reported on H and its payloads are found across pages', () => {
  const snapshot = job(release, 'snapshot');
  assert.match(snapshot, /statuses: write/);
  assert.match(snapshot, /gh api --paginate/);
  assert.match(snapshot, /candidate-sha=\$candidate/);
  assert.match(snapshot, /-f state=pending -f context='Snapshot ready'/);
  const status = job(release, 'snapshot-status');
  assert.match(status, /needs: \[snapshot, snapshot-acceptance\]/);
  assert.match(
    status,
    /if: always\(\) && needs\.snapshot\.outputs\.candidate-sha != ''/
  );
  assert.match(status, /context='Snapshot ready'/);
  assert.match(status, /test "\$state" = success/);
});

// GitHub exposes needs.<job>.result/outputs only for jobs listed in `needs`;
// anything else is silently empty. Check every reference structurally.
test("every needs.<job> reference names a job in that job's needs", () => {
  for (const file of [
    '.github/workflows/release.yml',
    '.github/workflows/version-packages.yml',
    '.github/workflows/test-native-npm-release.yml',
  ]) {
    const source = read(file);
    const jobs = section(source, 'jobs', 0);
    const names = [...jobs.matchAll(/^ {2}([\w-]+):$/gm)].map(
      ([, name]) => name
    );
    assert.ok(names.length > 0, file);
    for (const name of names) {
      const body = job(source, name);
      const inline = /^ {4}needs: (.+)$/m.exec(body)?.[1];
      let needs = [];
      if (inline) {
        needs = inline
          .replace(/^\[|\]$/g, '')
          .split(',')
          .map(entry => entry.trim());
      } else if (/^ {4}needs:$/m.test(body)) {
        needs = (
          section(body, 'needs', 4).match(/^ {6}- ([\w-]+)$/gm) || []
        ).map(line => line.trim().slice(2));
      }
      const referenced = new Set(
        [...body.matchAll(/needs\.([\w-]+)\./g)].map(([, ref]) => ref)
      );
      for (const ref of referenced) {
        assert.ok(
          needs.includes(ref),
          `${file} ${name} reads needs.${ref} without needing it`
        );
      }
    }
  }
});

test('every publish path checks npm trusted publishing before publishing anything', () => {
  const before = (source, first, later) => {
    const a = source.indexOf(`- name: ${first}\n`);
    const b = source.indexOf(`- name: ${later}\n`);
    assert.ok(a !== -1 && b !== -1 && a < b, `${first} before ${later}`);
  };
  const publish = job(release, 'publish');
  before(
    publish,
    'Check npm trusted publishing for every saved package',
    'Publish saved Python distributions'
  );
  assert.match(
    publish,
    /NPM_MANIFEST: \$\{\{ runner\.temp \}\}\/release\/npm\/manifest\.json/
  );
  before(
    job(release, 'snapshot'),
    'Check npm trusted publishing for every snapshot package',
    'Publish snapshot npm packages with the snapshot tag'
  );
});

test('both publish jobs save verified hashes independently of CLI promotion', () => {
  const { parse } = require('yaml');
  const { jobs } = parse(release);
  for (const [name, dir] of [
    ['snapshot', 'snapshot'],
    ['publish', 'release'],
  ]) {
    const { steps } = jobs[name];
    const index = steps.findIndex(step => step.id === 'publish');
    const [publish, record] = steps.slice(index, index + 2);
    assert.equal(
      publish.env.NPM_PUBLISH_RECEIPT,
      '${{ runner.temp }}/npm-publish.tsv'
    );
    assert.equal(record.uses, './.github/actions/record-npm-integrity');
    assert.equal(
      record.with.manifest,
      '${{ runner.temp }}/' + dir + '/npm/manifest.json'
    );
    assert.equal(
      record.with['publish-outcome'],
      '${{ steps.publish.outcome }}'
    );
    assert.equal(
      record.if,
      "!cancelled() && (steps.publish.outcome == 'success' || steps.publish.outcome == 'failure')"
    );
    assert.equal(record.id, 'records');
    assert.equal(
      jobs[name].outputs['integrity-report-id'],
      '${{ steps.records.outputs.artifact-id }}'
    );
    assert.doesNotMatch(
      job(release, name),
      /CLI_RELEASE_NOTES_DATABASE_URL|store-npm-integrity\.mjs/
    );
  }
  const action = parse(read('.github/actions/record-npm-integrity/action.yml'));
  const [verify, upload] = action.runs.steps;
  assert.equal(action.runs.steps.length, 2);
  assert.match(
    verify.run,
    /failure\) args=\(--receipt "\$RUNNER_TEMP\/npm-publish\.tsv" "\$MANIFEST"\)/
  );
  assert.match(verify.run, /success\) args=\("\$MANIFEST"\)/);
  assert.match(upload.uses, /^actions\/upload-artifact@[a-f0-9]{40}$/);
  assert.equal(upload.with.path, '${{ runner.temp }}/npm-integrity.json');
  assert.equal(
    upload.with.name,
    'npm-integrity-${{ github.job }}-attempt-${{ github.run_attempt }}'
  );
  assert.equal(upload.if, "steps.verify.outputs.records == 'true'");
  assert.equal(upload.id, 'upload');
  assert.equal(
    action.outputs['artifact-id'].value,
    '${{ steps.upload.outputs.artifact-id }}'
  );
});

test('only a separate read-only job imports the exact report from this run', () => {
  const { parse } = require('yaml');
  const { jobs } = parse(release);
  const store = jobs['store-npm-integrity'];
  assert.deepEqual(store.needs, ['snapshot', 'publish']);
  assert.deepEqual(store.permissions, { contents: 'read', actions: 'read' });
  for (const step of store.steps.filter(step => step.uses)) {
    assert.match(step.uses, /@[a-f0-9]{40}$/);
  }
  const download = store.steps.find(step =>
    step.uses?.startsWith('actions/download-artifact@')
  );
  assert.equal(
    download.with['artifact-ids'],
    '${{ needs.publish.outputs.integrity-report-id || needs.snapshot.outputs.integrity-report-id }}'
  );
  assert.equal(download.with['run-id'], '${{ github.run_id }}');
  assert.equal(download.with.path, '${{ runner.temp }}/integrity');
  assert.equal(download.with['merge-multiple'], true);
  const write = store.steps.at(-1);
  assert.equal(
    write.run,
    'node utils/store-npm-integrity.mjs --apply "$RUNNER_TEMP/integrity/npm-integrity.json"'
  );
  assert.deepEqual(
    store.steps.filter(step => step.env?.CLI_RELEASE_NOTES_DATABASE_URL),
    [write]
  );
  for (const other of Object.values(jobs)) {
    assert.ok(!other.needs?.includes('store-npm-integrity'));
  }
});
