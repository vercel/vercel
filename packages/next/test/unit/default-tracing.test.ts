import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareDefaultTracing } from '../../src/default-tracing';

const NEXT_VERSION = '16.5.0-canary.41';

describe('prepareDefaultTracing', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  async function tempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  }

  async function writePackage(
    dir: string,
    name: string,
    version: string,
    extra = ''
  ): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ name, version, main: 'index.js' })
    );
    await fs.writeFile(
      path.join(dir, 'index.js'),
      `module.exports = { ${extra} }\n`
    );
  }

  async function setup(): Promise<{ entryPath: string; packagesDir: string }> {
    const entryPath = await tempDir('next-tracing-app-');
    const packagesDir = await tempDir('next-tracing-image-');
    // The image links @vercel/otel from elsewhere, so the copy must dereference.
    const otelReal = path.join(packagesDir, 'otel-real');
    await writePackage(
      otelReal,
      '@vercel/otel',
      '2.2.0',
      'registerOTel(options) { console.log(JSON.stringify(options)) }'
    );
    await fs.mkdir(path.join(packagesDir, '@vercel'), { recursive: true });
    await fs.symlink(otelReal, path.join(packagesDir, '@vercel', 'otel'));
    await writePackage(
      path.join(packagesDir, '@opentelemetry', 'api-logs'),
      '@opentelemetry/api-logs',
      '0.218.0'
    );
    await writePackage(
      path.join(packagesDir, '@opentelemetry', 'api'),
      '@opentelemetry/api',
      '1.9.0'
    );
    return { entryPath, packagesDir };
  }

  function env(packagesDir: string | undefined, enabled = '1') {
    return {
      VERCEL_DEFAULT_TRACING_ENABLED: enabled,
      VERCEL_OTEL_PACKAGES_DIR: packagesDir,
    };
  }

  function otelDir(entryPath: string): string {
    return path.join(entryPath, '.vercel', 'otel');
  }

  // ESLint and Prettier skip node_modules by default.
  function wrapperPath(entryPath: string): string {
    return path.join(
      otelDir(entryPath),
      'node_modules',
      '@vercel',
      'default-tracing',
      'instrumentation.mjs'
    );
  }

  async function leftoverTree(entryPath: string): Promise<void> {
    await fs.mkdir(path.dirname(wrapperPath(entryPath)), { recursive: true });
    await fs.writeFile(
      wrapperPath(entryPath),
      'export function register() {}\n'
    );
  }

  function copied(entryPath: string, name: string): string {
    return path.join(otelDir(entryPath), 'node_modules', name);
  }

  async function exists(file: string): Promise<boolean> {
    return fs.stat(file).then(
      () => true,
      () => false
    );
  }

  it('copies the image packages and writes the wrapper', async () => {
    const { entryPath, packagesDir } = await setup();

    const outcome = await prepareDefaultTracing(
      entryPath,
      env(packagesDir),
      NEXT_VERSION
    );

    expect(outcome).toEqual({
      outcome: 'prepared',
      entry:
        './.vercel/otel/node_modules/@vercel/default-tracing/instrumentation.mjs',
    });

    const wrapper = wrapperPath(entryPath);
    expect(path.join(entryPath, outcome?.entry ?? '')).toBe(wrapper);
    const source = await fs.readFile(wrapper, 'utf8');
    expect(source).toContain("await import('@vercel/otel')");
    expect(source).toContain('process.env.VERCEL_PROJECT_NAME');

    const otelStat = await fs.lstat(copied(entryPath, '@vercel/otel'));
    expect(otelStat.isSymbolicLink()).toBe(false);
    const req = createRequire(wrapper);
    for (const name of [
      '@vercel/otel',
      '@opentelemetry/api-logs',
      '@opentelemetry/api',
    ]) {
      expect(await fs.realpath(req.resolve(name))).toBe(
        await fs.realpath(path.join(copied(entryPath, name), 'index.js'))
      );
    }
  });

  it('writes a wrapper whose register() starts @vercel/otel with the project name', async () => {
    const { entryPath, packagesDir } = await setup();
    await prepareDefaultTracing(entryPath, env(packagesDir), NEXT_VERSION);

    const wrapper = wrapperPath(entryPath);
    const output = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const m = await import(${JSON.stringify(pathToFileURL(wrapper).href)}); await m.register()`,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          NEXT_RUNTIME: 'nodejs',
          VERCEL_PROJECT_NAME: 'my-site',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    expect(output.trim()).toBe('{"serviceName":"my-site"}');
  });

  it('writes a wrapper whose register() does nothing on the Edge runtime', async () => {
    const { entryPath, packagesDir } = await setup();
    await prepareDefaultTracing(entryPath, env(packagesDir), NEXT_VERSION);

    const wrapper = wrapperPath(entryPath);
    const output = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const m = await import(${JSON.stringify(pathToFileURL(wrapper).href)}); await m.register()`,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, NEXT_RUNTIME: 'edge' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    expect(output.trim()).toBe('');
  });

  it('writes a wrapper that loads as ESM in a "type": "commonjs" app', async () => {
    const { entryPath, packagesDir } = await setup();
    await fs.writeFile(
      path.join(entryPath, 'package.json'),
      JSON.stringify({ name: 'app', type: 'commonjs' })
    );

    await prepareDefaultTracing(entryPath, env(packagesDir), NEXT_VERSION);

    const wrapper = wrapperPath(entryPath);
    const output = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const m = await import(${JSON.stringify(pathToFileURL(wrapper).href)}); console.log(typeof m.register)`,
      ],
      { encoding: 'utf8' }
    );
    expect(output.trim()).toBe('function');
  });

  it('writes a wrapper whose register() warns instead of throwing when @vercel/otel fails', async () => {
    const { entryPath, packagesDir } = await setup();
    await prepareDefaultTracing(entryPath, env(packagesDir), NEXT_VERSION);
    await fs.writeFile(
      path.join(copied(entryPath, '@vercel/otel'), 'index.js'),
      "throw new Error('boom')\n"
    );

    const wrapper = wrapperPath(entryPath);
    const output = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const m = await import(${JSON.stringify(pathToFileURL(wrapper).href)}); await m.register(); console.log('resolved')`,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, NEXT_RUNTIME: 'nodejs', FORCE_COLOR: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30_000,
      }
    );
    expect(output.trim()).toBe('resolved');
  });

  it('skips @opentelemetry/api nested under a copied package', async () => {
    const { entryPath, packagesDir } = await setup();
    await writePackage(
      path.join(
        packagesDir,
        '@opentelemetry',
        'api-logs',
        'node_modules',
        '@opentelemetry',
        'api'
      ),
      '@opentelemetry/api',
      '1.10.0'
    );

    await prepareDefaultTracing(entryPath, env(packagesDir), NEXT_VERSION);

    const apiLogs = copied(entryPath, '@opentelemetry/api-logs');
    expect(
      await exists(path.join(apiLogs, 'node_modules', '@opentelemetry', 'api'))
    ).toBe(false);
    const req = createRequire(path.join(apiLogs, 'index.js'));
    expect(await fs.realpath(req.resolve('@opentelemetry/api'))).toBe(
      await fs.realpath(
        path.join(copied(entryPath, '@opentelemetry/api'), 'index.js')
      )
    );
  });

  it('replaces a tree left by an earlier build', async () => {
    const { entryPath, packagesDir } = await setup();
    await fs.mkdir(otelDir(entryPath), { recursive: true });
    await fs.writeFile(path.join(otelDir(entryPath), 'stale'), '');

    await prepareDefaultTracing(entryPath, env(packagesDir), NEXT_VERSION);

    expect(await exists(path.join(otelDir(entryPath), 'stale'))).toBe(false);
    expect(await exists(wrapperPath(entryPath))).toBe(true);
  });

  it.each([
    ['unset', undefined],
    ['0', '0'],
    ['true', 'true'],
  ])('removes a leftover tree and records not_enabled when default tracing is %s', async (_label, enabled) => {
    const { entryPath, packagesDir } = await setup();
    await leftoverTree(entryPath);

    const outcome = await prepareDefaultTracing(
      entryPath,
      {
        VERCEL_DEFAULT_TRACING_ENABLED: enabled,
        VERCEL_OTEL_PACKAGES_DIR: packagesDir,
      },
      NEXT_VERSION
    );

    expect(outcome).toEqual({ outcome: 'not_enabled' });
    expect(await exists(otelDir(entryPath))).toBe(false);
  });

  async function projectOtelApi(
    entryPath: string,
    version: string
  ): Promise<void> {
    await writePackage(
      path.join(entryPath, 'node_modules', '@opentelemetry', 'api'),
      '@opentelemetry/api',
      version
    );
  }

  // pnpm's isolated layout: `next` is a symlink into node_modules/.pnpm, and a
  // dependency's @opentelemetry/api is hoisted to node_modules/.pnpm/node_modules,
  // which Next.js can resolve but the project root can't.
  async function apiOnlyNextSees(
    entryPath: string,
    version: string
  ): Promise<void> {
    const modules = path.join(entryPath, 'node_modules');
    const nextReal = path.join(
      modules,
      '.pnpm',
      'next@16.5.0',
      'node_modules',
      'next'
    );
    await writePackage(nextReal, 'next', '16.5.0');
    await fs.symlink(nextReal, path.join(modules, 'next'));
    await writePackage(
      path.join(modules, '.pnpm', 'node_modules', '@opentelemetry', 'api'),
      '@opentelemetry/api',
      version
    );
  }

  it.each([
    '1.10.0',
    '2.0.0',
    '1.9.0-rc.0',
  ])('leaves no tree when the project has @opentelemetry/api %s', async version => {
    const { entryPath, packagesDir } = await setup();
    await projectOtelApi(entryPath, version);

    const outcome = await prepareDefaultTracing(
      entryPath,
      env(packagesDir),
      NEXT_VERSION
    );

    expect(outcome?.outcome).toBe('project_api_incompatible');
    expect(await exists(otelDir(entryPath))).toBe(false);
  });

  it.each([
    '1.0.0',
    '1.6.0',
    '1.9.1',
  ])('prepares the tree when the project has @opentelemetry/api %s', async version => {
    const { entryPath, packagesDir } = await setup();
    await projectOtelApi(entryPath, version);

    const outcome = await prepareDefaultTracing(
      entryPath,
      env(packagesDir),
      NEXT_VERSION
    );

    expect(outcome?.outcome).toBe('prepared');
  });

  it('leaves no tree when only Next.js resolves @opentelemetry/api 1.10.0', async () => {
    const { entryPath, packagesDir } = await setup();
    await apiOnlyNextSees(entryPath, '1.10.0');

    const outcome = await prepareDefaultTracing(
      entryPath,
      env(packagesDir),
      NEXT_VERSION
    );

    expect(outcome?.outcome).toBe('project_api_incompatible');
    expect(await exists(otelDir(entryPath))).toBe(false);
  });

  it('prepares the tree when only Next.js resolves @opentelemetry/api 1.9.0', async () => {
    const { entryPath, packagesDir } = await setup();
    await apiOnlyNextSees(entryPath, '1.9.0');

    const outcome = await prepareDefaultTracing(
      entryPath,
      env(packagesDir),
      NEXT_VERSION
    );

    expect(outcome?.outcome).toBe('prepared');
  });

  it.each([
    ['unset', undefined],
    ['blank', '  '],
  ])('removes a leftover tree when the packages dir is %s', async (_label, dir) => {
    const { entryPath } = await setup();
    await leftoverTree(entryPath);

    const outcome = await prepareDefaultTracing(
      entryPath,
      env(dir),
      NEXT_VERSION
    );

    expect(outcome).toEqual({ outcome: 'image_no_packages_dir' });
    expect(await exists(otelDir(entryPath))).toBe(false);
  });

  it.each([
    '@vercel/otel',
    '@opentelemetry/api-logs',
    '@opentelemetry/api',
  ])('leaves no tree when the build image is missing %s', async name => {
    const { entryPath, packagesDir } = await setup();
    await fs.rm(path.join(packagesDir, name), { recursive: true });
    await fs.mkdir(otelDir(entryPath), { recursive: true });

    const outcome = await prepareDefaultTracing(
      entryPath,
      env(packagesDir),
      NEXT_VERSION
    );

    expect(outcome?.outcome).toBe('image_missing_package');
    expect(await exists(otelDir(entryPath))).toBe(false);
  });

  it.each([
    '1.10.0',
    '1.8.0',
    '1.9.0-rc.0',
  ])('leaves no tree when the build image has @opentelemetry/api %s', async version => {
    const { entryPath, packagesDir } = await setup();
    await writePackage(
      path.join(packagesDir, '@opentelemetry', 'api'),
      '@opentelemetry/api',
      version
    );

    const outcome = await prepareDefaultTracing(
      entryPath,
      env(packagesDir),
      NEXT_VERSION
    );

    expect(outcome?.outcome).toBe('image_api_not_1_9');
    expect(await exists(otelDir(entryPath))).toBe(false);
  });

  it('leaves no tree when a copied package has runtime dependencies', async () => {
    const { entryPath, packagesDir } = await setup();
    const pkgPath = path.join(packagesDir, '@vercel', 'otel', 'package.json');
    const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8'));
    await fs.writeFile(
      pkgPath,
      JSON.stringify({ ...pkg, dependencies: { 'some-runtime-dep': '^1.0.0' } })
    );

    const outcome = await prepareDefaultTracing(
      entryPath,
      env(packagesDir),
      NEXT_VERSION
    );

    expect(outcome?.outcome).toBe('image_runtime_dependencies');
    expect(await exists(otelDir(entryPath))).toBe(false);
  });

  it('allows api-logs to depend on the copied @opentelemetry/api', async () => {
    const { entryPath, packagesDir } = await setup();
    const pkgPath = path.join(
      packagesDir,
      '@opentelemetry',
      'api-logs',
      'package.json'
    );
    const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8'));
    await fs.writeFile(
      pkgPath,
      JSON.stringify({
        ...pkg,
        dependencies: { '@opentelemetry/api': '^1.3.0' },
      })
    );

    await prepareDefaultTracing(entryPath, env(packagesDir), NEXT_VERSION);

    expect(await exists(wrapperPath(entryPath))).toBe(true);
  });

  it('does not throw when .vercel/otel cannot be written', async () => {
    const { entryPath, packagesDir } = await setup();
    await fs.writeFile(path.join(entryPath, '.vercel'), 'blocked');

    await expect(
      prepareDefaultTracing(entryPath, env(packagesDir), NEXT_VERSION)
    ).resolves.toEqual({
      outcome: 'error',
      errorCode: expect.stringMatching(/^E[A-Z]+$/),
    });
  });

  it.each([
    ['16.5.0-canary.39', 'before instrumentationInject'],
    ['16.4.5', 'the stable release before 16.5'],
  ])('skips Next.js %s, %s, and removes a leftover tree', async version => {
    const { entryPath, packagesDir } = await setup();
    await leftoverTree(entryPath);

    const outcome = await prepareDefaultTracing(
      entryPath,
      env(packagesDir),
      version
    );

    expect(outcome?.outcome).toBe('next_version_too_old');
    expect(await exists(otelDir(entryPath))).toBe(false);
  });

  it.each([
    '16.5.0-canary.40',
    '16.5.0',
    '17.0.0',
  ])('prepares the tree on Next.js %s', async version => {
    const { entryPath, packagesDir } = await setup();

    const outcome = await prepareDefaultTracing(
      entryPath,
      env(packagesDir),
      version
    );

    expect(outcome?.outcome).toBe('prepared');
    expect(await exists(wrapperPath(entryPath))).toBe(true);
  });
});
