const { classifyProcess } = require('./dd-trace-ci-process');

const node = '/usr/bin/node';
const winNode = 'C:\\hostedtoolcache\\node\\24\\x64\\node.exe';

describe('classifyProcess', () => {
  test.each([
    [
      'the CLI test wrapper',
      [node, '/repo/internals/cli-core/scripts/test.mjs', '--run'],
      { isTestRunner: false, isVitestWorker: false },
    ],
    [
      'pnpm',
      [node, '/usr/lib/node_modules/pnpm/bin/pnpm.cjs', 'run', 'test-unit'],
      { isTestRunner: false, isVitestWorker: false },
    ],
    [
      'the vitest main process',
      [node, '/repo/node_modules/vitest/vitest.mjs', '--config', 'x.mts'],
      { isTestRunner: true, isVitestWorker: false },
    ],
    [
      'a vitest fork worker',
      [node, '/repo/node_modules/vitest/dist/workers/forks.js'],
      { isTestRunner: true, isVitestWorker: true },
    ],
    [
      'a vitest fork worker from the pnpm store',
      [
        node,
        '/repo/node_modules/.pnpm/vitest@4.0.0/node_modules/vitest/dist/workers/forks.js',
      ],
      { isTestRunner: true, isVitestWorker: true },
    ],
    [
      'the vitest main process on Windows',
      [winNode, 'D:\\a\\repo\\node_modules\\vitest\\vitest.mjs', '--run'],
      { isTestRunner: true, isVitestWorker: false },
    ],
    [
      'a vitest fork worker on Windows',
      [winNode, 'D:\\a\\repo\\node_modules\\vitest\\dist\\workers\\forks.js'],
      { isTestRunner: true, isVitestWorker: true },
    ],
    [
      'the CLI test wrapper on Windows',
      [winNode, 'D:\\a\\repo\\internals\\cli-core\\scripts\\test.mjs'],
      { isTestRunner: false, isVitestWorker: false },
    ],
    [
      'a CLI subprocess started by a test',
      [node, '/repo/internals/cli-core/dist/vc.js', 'whoami'],
      { isTestRunner: false, isVitestWorker: false },
    ],
  ])('%s', (_name, argv, expected) => {
    expect(classifyProcess(argv)).toEqual(expected);
  });
});
