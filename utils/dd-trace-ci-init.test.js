const { execFileSync } = require('node:child_process');

const nodeOptions = `--require=${JSON.stringify(require.resolve('./dd-trace-ci-init'))}`;

function runPreload(script, disabled) {
  const output = execFileSync(
    process.execPath,
    [
      '-e',
      `console.log(JSON.stringify({
        sameURL: require('node:url').URL === globalThis.URL,
        disabled: process.env.DD_TRACE_DISABLED_INSTRUMENTATIONS,
        tracerLoaded: Boolean(require.cache[require.resolve('dd-trace/ci/init')]),
        nodeOptions: process.env.NODE_OPTIONS,
      }))`,
      script,
    ],
    {
      cwd: __dirname,
      encoding: 'utf8',
      timeout: 5000,
      env: {
        ...process.env,
        NODE_OPTIONS: nodeOptions,
        DD_CIVISIBILITY_ENABLED: 'true',
        DD_VITEST_WORKER: '1',
        DD_TRACE_DISABLED_INSTRUMENTATIONS: disabled,
      },
    }
  );
  return JSON.parse(output);
}

describe('Datadog CI preload', () => {
  test.each([
    [undefined, 'url'],
    [' http, , dns ', 'http,dns,url'],
    [' http, url, dns, url ', 'http,url,dns'],
  ])('keeps the native URL in a test runner with disabled=%s', (input, expected) => {
    expect(runPreload('vitest.mjs', input)).toEqual({
      sameURL: true,
      disabled: expected,
      tracerLoaded: true,
      nodeOptions,
    });
  });

  test('leaves non-runner processes untouched', () => {
    const disabled = ' http, dns ';
    expect(runPreload('pnpm.cjs', disabled)).toEqual({
      sameURL: true,
      disabled,
      tracerLoaded: false,
      nodeOptions,
    });
  });
});
