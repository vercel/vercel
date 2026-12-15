const { classifyProcess } = require('./dd-trace-ci-process');

// CI preloads this file into every Node process with NODE_OPTIONS. Wrappers
// such as pnpm and internals/cli-core/scripts/test.mjs start vitest, so they
// pass NODE_OPTIONS through untouched. vitest's main process and its pool
// workers load dd-trace, and the main process keeps NODE_OPTIONS so its workers
// load it too.
const { isTestRunner, isVitestWorker } = classifyProcess(process.argv);

if (isTestRunner) {
  // TODO: remove once https://github.com/vercel/nft/pull/656 is released and @vercel/nft is bumped
  const disabled = (process.env.DD_TRACE_DISABLED_INSTRUMENTATIONS ?? '')
    .split(',')
    .map(name => name.trim())
    .filter(
      (name, index, names) =>
        name && (name !== 'url' || names.indexOf(name) === index)
    );
  if (!disabled.includes('url')) disabled.push('url');
  process.env.DD_TRACE_DISABLED_INSTRUMENTATIONS = disabled.join(',');

  // vitest and its runner are ES modules. dd-trace sees them only through its
  // ES module loader hook, which register.js installs. Without it, dd-trace
  // sends HTTP spans but no test spans.
  require('dd-trace/register.js');
  require('dd-trace/ci/init');
}

// Prevent the Datadog preload from leaking into child processes spawned by
// tests, such as runtime fixture lambdas and CLI subprocesses.
if (isVitestWorker) {
  delete process.env.NODE_OPTIONS;
}
