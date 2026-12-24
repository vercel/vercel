import { describe, expect, test } from 'vitest';
import cliUnitConfig from '../../cli-core/storm.config.ts';
import config from '../storm.config.ts';
import {
  BUILD_SCRIPT,
  INSTALL_SCRIPT,
  RUNNER_NAME,
  RUNNER_SNAPSHOT,
  RUNNER_VCPUS,
  TOOLCHAIN_BASE_FILES,
  TOOLCHAIN_SCRIPT,
} from './runner-recipe/scripts.ts';

const { runner } = config;
if (runner?.kind !== 'vercel-sandbox') {
  throw new Error('storm.config.ts should run in a Vercel Sandbox runner');
}
const options = runner.options;

describe("storm.config.ts's runner", () => {
  test('is plain data, as storm 0.23+ loads it', () => {
    expect(JSON.parse(JSON.stringify(config))).toEqual(config);
  });

  test("installs the base's pnpm and Rust in its toolchain step", () => {
    expect(options.snapshot.toolchains).toEqual([
      {
        label: 'Installing the toolchains',
        baseFiles: TOOLCHAIN_BASE_FILES,
        script: TOOLCHAIN_SCRIPT,
      },
    ]);
  });

  test('prebuilds the snapshot with the install and the CLI build, and scopes run.install', () => {
    expect(options.snapshot.prebuild).toEqual([
      { label: 'pnpm install', script: INSTALL_SCRIPT },
      options.run.build,
    ]);
    expect(options.run.install).toEqual({
      label: 'pnpm install',
      script: INSTALL_SCRIPT,
      whenChanged: ['**/package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'],
    });
    expect(options.run.build).toEqual({
      label: 'The CLI build',
      script: BUILD_SCRIPT,
    });
  });

  test('uses no sandbox credentials and no npm login', () => {
    expect(options.credentials).toBeUndefined();
    expect(options.managedCredentials).toBeUndefined();
    expect(options.unsafeSecretEnvVars).toBeUndefined();
    expect(INSTALL_SCRIPT).toContain('pnpm install --frozen-lockfile');
    expect(INSTALL_SCRIPT).not.toContain('_authToken');
  });

  test('sizes the runner to the Testserver sandbox count', () => {
    expect(options.vcpus).toEqual(RUNNER_VCPUS);
    expect(RUNNER_VCPUS).toEqual({
      resource: 'testserverPool',
      option: 'sandboxes',
      per: 2,
      min: 8,
      max: 16,
    });
  });

  test('has an unsandboxed suite on the launch machine, for CI', () => {
    expect(config.suites?.unsandboxed?.runner).toEqual({
      kind: 'launch-machine',
    });
  });
});

describe("storm.config.ts's tests", () => {
  test('runs Vitest and counts the test files first', () => {
    expect(config.driver).toBe('vitest');
    expect(config.testPlan).toBe(true);
  });

  test('gives every run a Testserver side, with 75m left on pool sandboxes', () => {
    expect(config.resources?.testserverPool).toEqual({
      build: 'stable',
      minTimeLeft: '75m',
    });
  });
});

describe("internals/cli-core/storm.config.ts's CLI unit lane", () => {
  test('is plain data and shares the default Node 24 snapshot with storm-suite', () => {
    expect(JSON.parse(JSON.stringify(cliUnitConfig))).toEqual(cliUnitConfig);
    expect(cliUnitConfig.driver).toBe('vitest');
    expect(cliUnitConfig.runner?.kind).toBe('vercel-sandbox');
    if (cliUnitConfig.runner?.kind !== 'vercel-sandbox') return;
    expect(cliUnitConfig.runner.options.name).toBe(RUNNER_NAME);
    expect(cliUnitConfig.runner.options.snapshot).toEqual(RUNNER_SNAPSHOT);
    expect(cliUnitConfig.runner.options.sandboxes).toEqual({
      max: 8,
      partitioning: 'driver',
    });
  });

  test('declares node20, node22, and node24 suites for CI matrix legs', () => {
    expect(Object.keys(cliUnitConfig.suites ?? {}).sort()).toEqual([
      'node20',
      'node22',
      'node24',
    ]);
  });
});
