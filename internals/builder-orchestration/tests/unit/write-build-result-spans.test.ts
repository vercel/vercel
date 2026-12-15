import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Span, type TraceEvent } from '@vercel/build-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createWriteBuildResult } from '../../src/write-build-result';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))
  );
});

async function writeWithBuildOutputPath(params: {
  workPath: string;
  outputDir: string;
  buildOutputPath: string;
}) {
  const events: TraceEvent[] = [];
  const span = new Span({
    name: 'vc.builder.writeBuildResult',
    reporter: { report: event => events.push(event) },
  });
  const { writeBuildResult } = createWriteBuildResult({
    debug() {},
    error() {},
  });

  await span.trace(writeSpan =>
    writeBuildResult({
      repoRootPath: params.workPath,
      outputDir: params.outputDir,
      buildResult: {
        buildOutputVersion: 3,
        buildOutputPath: params.buildOutputPath,
      },
      build: { use: '@vercel/test-builder', src: 'package.json' },
      builder: { version: 2, build: async () => ({ output: {} }) },
      builderPkg: { name: '@vercel/test-builder' },
      vercelConfig: null,
      standalone: false,
      workPath: params.workPath,
      span: writeSpan,
    })
  );

  const root = events.find(event => event.name === span.name);
  const children = events
    .filter(event => event.parentId === root?.id)
    .map(event => event.name);
  return { root, children };
}

async function createWorkPath() {
  const workPath = await mkdtemp(join(tmpdir(), 'write-build-result-spans-'));
  tempDirs.push(workPath);
  return workPath;
}

describe('writeBuildResult() spans for a build output path', () => {
  it('reports clean-ignored-files when the builder wrote into the output directory', async () => {
    const workPath = await createWorkPath();
    const outputDir = join(workPath, '.vercel', 'output');
    await mkdir(join(outputDir, 'static'), { recursive: true });
    await writeFile(join(outputDir, 'static', 'index.html'), 'hello');

    const { root, children } = await writeWithBuildOutputPath({
      workPath,
      outputDir,
      buildOutputPath: outputDir,
    });

    expect(root?.tags.mergeMode).toBe('clean-ignored-files');
    expect(children).toEqual([
      'vc.builder.getVercelIgnore',
      'vc.builder.cleanIgnoredFiles',
    ]);
    expect(existsSync(join(outputDir, 'static', 'index.html'))).toBe(true);
  });

  it('reports merge when the builder wrote into another directory', async () => {
    const workPath = await createWorkPath();
    const outputDir = join(workPath, '.vercel', 'output');
    const builderOutput = join(workPath, 'app', '.vercel', 'output');
    await mkdir(join(builderOutput, 'static'), { recursive: true });
    await writeFile(join(builderOutput, 'static', 'index.html'), 'hello');

    const { root, children } = await writeWithBuildOutputPath({
      workPath,
      outputDir,
      buildOutputPath: builderOutput,
    });

    expect(root?.tags.mergeMode).toBe('merge');
    expect(children).toEqual([
      'vc.builder.getVercelIgnore',
      'vc.builder.mergeBuildOutput',
    ]);
    expect(existsSync(join(outputDir, 'static', 'index.html'))).toBe(true);
  });
});

describe('writeBuildResult() static files for a build output path', () => {
  async function writeStaticFiles(buildOutputPath: string) {
    await mkdir(join(buildOutputPath, 'static', 'assets'), { recursive: true });
    for (const file of [
      'index.html',
      '.dockerignore',
      'assets/.containerignore',
    ]) {
      await writeFile(join(buildOutputPath, 'static', file), file);
    }
  }

  function expectNoContainerIgnoreFiles(outputDir: string) {
    const staticDir = join(outputDir, 'static');
    expect(existsSync(join(staticDir, 'index.html'))).toBe(true);
    expect(existsSync(join(staticDir, '.dockerignore'))).toBe(false);
    expect(existsSync(join(staticDir, 'assets', '.containerignore'))).toBe(
      false
    );
  }

  it('leaves out container ignore files the builder wrote into the output directory', async () => {
    const workPath = await createWorkPath();
    const outputDir = join(workPath, '.vercel', 'output');
    await writeStaticFiles(outputDir);

    await writeWithBuildOutputPath({
      workPath,
      outputDir,
      buildOutputPath: outputDir,
    });

    expectNoContainerIgnoreFiles(outputDir);
  });

  it('leaves out container ignore files merged into existing static files', async () => {
    const workPath = await createWorkPath();
    const outputDir = join(workPath, '.vercel', 'output');
    const buildOutputPath = join(workPath, 'app', '.vercel', 'output');
    // Only entries merged into an existing directory go through the filter.
    await mkdir(join(outputDir, 'static', 'assets'), { recursive: true });
    await writeStaticFiles(buildOutputPath);

    await writeWithBuildOutputPath({ workPath, outputDir, buildOutputPath });

    expectNoContainerIgnoreFiles(outputDir);
  });
});
