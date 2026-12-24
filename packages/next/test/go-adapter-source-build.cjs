// Run the real builder against source, optionally restoring its cache into a
// second clean work directory. Deployment is a separate, explicit CLI command.
const assert = require('assert/strict');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const { parseArgs } = require('util');
const { glob } = require('@vercel/build-utils');
const builder = require('../');

async function main() {
  const { values } = parseArgs({
    options: {
      source: { type: 'string' },
      'cache-roundtrip': { type: 'boolean', default: false },
    },
  });
  const source = await fs.realpath(
    values.source || path.join(__dirname, 'fixtures/00-go-adapter')
  );
  const packageJson = await fs.readJSON(path.join(source, 'package.json'));
  assert(
    (process.platform === 'linux' && process.arch === 'x64') ||
      packageJson.dependencies?.['@next/swc']?.startsWith('file:'),
    'This harness targets the Linux x64 deployment runtime by default. ' +
      'For local macOS/Windows builds, stage matching packages with the ' +
      'producer pack-next.ts --deployable-tar command and pass --source <copy>.'
  );
  const files = await glob('**', source);
  for (const name of Object.keys(files)) {
    const segments = name.split(/[\\/]/);
    assert(
      !segments.some(segment => segment.startsWith('.env')),
      'Source must not contain environment credential files'
    );
    if (
      segments.some(segment =>
        ['node_modules', '.git', '.next', '.vercel'].includes(segment)
      )
    ) {
      delete files[name];
    }
  }
  const manifest = await fs.readJSON(path.join(source, 'vercel.json'));
  assert.equal(manifest.build.env.NEXT_ENABLE_ADAPTER, '1');
  assert(!manifest.build.env.NEXT_BUILDER_INTEGRATION);
  Object.assign(process.env, manifest.build.env, {
    CI: '1',
    NEXT_TELEMETRY_DISABLED: '1',
  });
  delete process.env.NEXT_BUILDER_INTEGRATION;

  let cache = {};
  const rounds = values['cache-roundtrip'] ? 2 : 1;
  for (let round = 0; round < rounds; round++) {
    const workPath = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'next-go-adapter-build-'))
    );
    const options = {
      files: { ...files, ...cache },
      workPath,
      entrypoint: 'package.json',
      config: {},
    };
    const result = await builder.build(options);
    assert.equal(
      result.buildOutputVersion,
      3,
      'Adapter must emit Build Output API'
    );
    assert(result.buildOutputPath, 'Builder must use the Adapter path');
    const functionFiles = await glob('**/.vc-config.json', {
      cwd: path.join(result.buildOutputPath, 'functions'),
    });
    let goFunctions = 0;
    let nodeFunctions = 0;
    for (const file of Object.values(functionFiles)) {
      const config = await fs.readJSON(file.fsPath);
      if (config.runtimeLanguage === 'go') {
        assert.equal(config.runtime, 'executable');
        goFunctions++;
      } else if (config.runtime.startsWith('nodejs')) {
        nodeFunctions++;
      }
    }
    assert.equal(goFunctions, 2, 'Both route.go outputs must be packaged');
    assert(nodeFunctions > 0, 'Node.js routes must coexist with Go');

    if (round + 1 < rounds) {
      cache = await builder.prepareCache(options);
      const paths = Object.keys(cache);
      assert(paths.some(name => name.includes('.vercel/cache/golang/')));
      assert(paths.some(name => name.includes('.next/cache/')));
    }
    const output = path.join(workPath, '.vercel/output');
    await fs.copy(result.buildOutputPath, output, { dereference: true });
    console.log(
      JSON.stringify({
        round: round === 0 ? 'cold' : 'restored',
        workPath,
        output,
        goFunctions,
        nodeFunctions,
      })
    );
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
