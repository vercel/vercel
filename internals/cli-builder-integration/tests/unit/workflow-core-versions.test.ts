import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tmpdir } from 'os';
import { join } from 'path';
import fs from 'fs-extra';
import {
  ALLOW_MIXED_WORKFLOW_CORE_VERSIONS_ENV,
  checkWorkflowCoreVersions,
  findWorkflowCoreVersions,
} from '../../src/workflow-core-versions';

const marker = (version: string) => `__WORKFLOW_CORE_COPY__@${version}__`;

/** A bundled runtime the way a bundler emits it: the marker is a plain literal. */
const bundledCore = (version: string) =>
  `var WORKFLOW_CORE_COPY_MARKER = "${marker(version)}";\nregister(WORKFLOW_CORE_COPY_MARKER);\n`;

describe('checkWorkflowCoreVersions', () => {
  let repoRoot: string;
  let outputDir: string;
  const output = { debug: vi.fn(), warn: vi.fn() };

  const writeFunction = async (
    name: string,
    files: Record<string, string>,
    filePathMap?: Record<string, string>
  ) => {
    const funcDir = join(outputDir, 'functions', `${name}.func`);
    await fs.outputJSON(join(funcDir, '.vc-config.json'), {
      runtime: 'nodejs22.x',
      handler: 'index.js',
      launcherType: 'Nodejs',
      ...(filePathMap && { filePathMap }),
    });
    for (const [path, contents] of Object.entries(files)) {
      await fs.outputFile(join(funcDir, path), contents);
    }
  };

  const check = () =>
    checkWorkflowCoreVersions({
      outputDir,
      repoRootPath: repoRoot,
      workPath: repoRoot,
      output,
    });

  beforeEach(async () => {
    repoRoot = await fs.mkdtemp(join(tmpdir(), 'workflow-core-versions-'));
    outputDir = join(repoRoot, '.vercel', 'output');
    await fs.outputJSON(join(repoRoot, 'package.json'), {
      dependencies: { eve: '1.5.0' },
    });
  });

  afterEach(async () => {
    await fs.remove(repoRoot);
    delete process.env[ALLOW_MIXED_WORKFLOW_CORE_VERSIONS_ENV];
    vi.clearAllMocks();
  });

  it('fails when two functions bundle different releases (two eve versions)', async () => {
    // Two agents, each built against a different eve release that vendors
    // its own runtime, sharing one deployment.
    await writeFunction('agents/support', {
      'index.js': bundledCore('5.7.0'),
    });
    await writeFunction('agents/billing', {
      'index.js': `${bundledCore('5.8.0')}${bundledCore('5.8.0')}`,
    });

    await expect(check()).rejects.toMatchObject({
      code: 'WORKFLOW_MIXED_CORE_VERSIONS',
      message: expect.stringContaining(
        '  - 5.7.0: functions/agents/support.func\n  - 5.8.0: functions/agents/billing.func'
      ),
    });
  });

  it('fails when one function bundles two releases', async () => {
    await writeFunction('api/chat', {
      'index.mjs': bundledCore('5.9.1'),
      'chunks/vendor.js': `x=${JSON.stringify(marker('5.8.0'))};`,
    });

    await expect(check()).rejects.toMatchObject({
      message: expect.stringContaining('CORRUPTED_EVENT_LOG'),
    });
  });

  it('reads traced node_modules copies, including releases without the marker', async () => {
    const legacyCore = join(
      repoRoot,
      'node_modules/legacy/node_modules/@workflow/core'
    );
    await fs.outputJSON(join(legacyCore, 'package.json'), {
      name: '@workflow/core',
      version: '5.6.0',
    });
    await fs.outputFile(join(legacyCore, 'dist/index.js'), 'export {};\n');
    await writeFunction(
      'api/start',
      { 'index.js': bundledCore('5.9.1') },
      {
        'node_modules/legacy/node_modules/@workflow/core/dist/index.js':
          'node_modules/legacy/node_modules/@workflow/core/dist/index.js',
      }
    );

    const versions = await findWorkflowCoreVersions({
      outputDir,
      repoRootPath: repoRoot,
    });
    expect([...versions.keys()].sort()).toEqual(['5.6.0', '5.9.1']);
    await expect(check()).rejects.toMatchObject({
      code: 'WORKFLOW_MIXED_CORE_VERSIONS',
    });
  });

  it('passes when every function bundles the same release', async () => {
    await writeFunction('api/a', { 'index.js': bundledCore('5.9.1') });
    await writeFunction('api/b', { 'index.js': bundledCore('5.9.1') });

    await expect(check()).resolves.toEqual(['5.9.1']);
  });

  it('warns instead of failing when the escape hatch is set', async () => {
    process.env[ALLOW_MIXED_WORKFLOW_CORE_VERSIONS_ENV] = '1';
    await writeFunction('api/a', { 'index.js': bundledCore('5.7.0') });
    await writeFunction('api/b', { 'index.js': bundledCore('5.8.0') });

    await expect(check()).resolves.toEqual(['5.7.0', '5.8.0']);
    expect(output.warn).toHaveBeenCalledWith(
      expect.stringContaining('more than one version')
    );
  });

  it('skips projects that do not depend on Workflow', async () => {
    await fs.outputJSON(join(repoRoot, 'package.json'), {
      dependencies: { next: '16.0.0' },
    });
    await writeFunction('api/a', { 'index.js': bundledCore('5.7.0') });
    await writeFunction('api/b', { 'index.js': bundledCore('5.8.0') });

    await expect(check()).resolves.toEqual([]);
  });
});
