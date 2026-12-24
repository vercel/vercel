/**
 * Says what kind of process the CI Datadog preload is running in.
 *
 * Splits paths on both separators, since a Windows path such as
 * `D:\a\node_modules\vitest\dist\workers\forks.js` has no `/`.
 *
 * @param {string[]} argv
 * @returns {{ isTestRunner: boolean, isVitestWorker: boolean }}
 */
function classifyProcess(argv) {
  const segments = argv.slice(1).flatMap(arg => arg.split(/[\\/]/));
  const executable = (argv[1] || '').split(/[\\/]/).pop() || '';
  const isTestRunner =
    executable.includes('vitest') || segments.includes('vitest');
  const isVitestWorker = isTestRunner && !executable.startsWith('vitest');
  return { isTestRunner, isVitestWorker };
}

module.exports = { classifyProcess };
