import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('.', import.meta.url));
const mode = process.argv[2];
const linux = process.platform === 'linux';
if (mode && !linux) {
  throw new Error('Optimized proxy race and fuzz checks require Linux.');
}
function test(args, race = false, target = './...', experimental = false) {
  console.log(`Testing ${experimental ? 'experimental' : 'legacy'} IPC proxy`);
  execFileSync('go', ['-C', 'bootstrap', 'test', ...args, target], {
    cwd,
    stdio: 'inherit',
    env: {
      ...process.env,
      CGO_ENABLED: race ? '1' : '0',
      VERCEL_EXPERIMENTAL_IPC_PROXY: experimental ? '1' : '',
    },
    timeout: 10 * 60 * 1000,
  });
}
function race() {
  test(['-tags', 'optimized', '-race', '-count=1'], true);
  test(['-tags', 'optimized', '-race', '-count=3'], true, './...', true);
}
function fuzz() {
  for (const name of [
    'FuzzHeaderStorageEquivalence',
    'FuzzAcceptedRequestMatchesNetHTTP',
    'FuzzChunkFramingAndFragmentation',
    'FuzzFragmentedPersistentExchanges',
    'FuzzHTTPFragmentedPersistentExchanges',
  ]) {
    test(
      [
        '-tags',
        'optimized',
        '-run=^$',
        `-fuzz=^${name}$`,
        `-fuzztime=${process.env.IPC_PROXY_FUZZ_TIME || '10s'}`,
        `-parallel=${name === 'FuzzHTTPFragmentedPersistentExchanges' ? 1 : 2}`,
      ],
      false,
      '.',
      true
    );
  }
}
if (mode === '--race') {
  race();
} else if (mode === '--fuzz') {
  fuzz();
} else if (mode) {
  throw new Error(`Unknown test mode: ${mode}`);
} else {
  test(['-count=1']);
  if (linux) {
    test(['-tags', 'optimized', '-count=1']);
    test(['-tags', 'optimized', '-count=1'], false, './...', true);
    race();
    fuzz();
  } else {
    console.log('Run test-go on Linux to check the optimized proxy.');
  }
}
