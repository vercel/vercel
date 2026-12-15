import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type BackendAdapter,
  defineAdapter,
  FRAMEWORK_ADAPTERS,
  getDevImportLoader,
  getFrameworkPreset,
  getTypecheckSkipReason,
  importsPackage,
  nodeAdapter,
  resolveAdapter,
  resolveBundleAdapter,
  resolveProjectAdapter,
  tsxImportLoader,
} from '../src/adapters/index';
import { findEntrypointOrThrow } from '../src/find-entrypoint';
import { introspection } from '../src/rolldown/introspection';

const tempDirs: string[] = [];
const makeTempDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'backends-adapters-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))
  );
});

const slugFor = (dependencies: Record<string, string>, preset?: string) =>
  resolveAdapter({ dependencies, preset }).slug;

describe('resolveAdapter', () => {
  it('falls back to the Node adapter without a framework dependency', () => {
    expect(resolveAdapter({})).toBe(nodeAdapter);
    expect(slugFor({ 'left-pad': '1.0.0' })).toBe('node');
  });

  it.each([
    ['@nestjs/core', 'nestjs'],
    ['express', 'express'],
    ['hono', 'hono'],
    ['elysia', 'elysia'],
    ['fastify', 'fastify'],
    ['koa', 'koa'],
    ['h3', 'h3'],
  ])('picks the adapter for a %s dependency', (dependency, slug) => {
    expect(slugFor({ [dependency]: '1.0.0' })).toBe(slug);
  });

  it('checks NestJS before Express', () => {
    expect(slugFor({ express: '5.0.0', '@nestjs/core': '11.0.0' })).toBe(
      'nestjs'
    );
  });

  it('follows the historical order for other combinations', () => {
    expect(slugFor({ hono: '4.0.0', express: '5.0.0' })).toBe('express');
    expect(slugFor({ h3: '1.0.0', koa: '2.0.0', fastify: '5.0.0' })).toBe(
      'fastify'
    );
  });

  it('ignores dependencies with an empty version, like before', () => {
    expect(slugFor({ express: '' })).toBe('node');
  });

  it('does not let a preset override the dependency check for built-in adapters', () => {
    // A Node-preset (or any preset) project that depends on express keeps the
    // Express entrypoint rules.
    expect(slugFor({ express: '5.0.0' }, 'node')).toBe('express');
    expect(slugFor({ express: '5.0.0' }, 'hono')).toBe('express');
    expect(slugFor({}, 'express')).toBe('node');
  });

  it('lets an adapter claim a preset before dependencies are checked', () => {
    const custom = defineAdapter({
      slug: 'custom',
      name: 'custom',
      detect: { dependency: 'custom-core', presets: ['custom'] },
    });
    const adapters = [...FRAMEWORK_ADAPTERS, custom];
    expect(
      resolveAdapter(
        { preset: 'custom', dependencies: { express: '5.0.0' } },
        adapters
      )
    ).toBe(custom);
    expect(
      resolveAdapter({ dependencies: { 'custom-core': '1.0.0' } }, adapters)
    ).toBe(custom);
    expect(resolveAdapter({ preset: 'other' }, adapters)).toBe(nodeAdapter);
  });
});

describe('resolveProjectAdapter', () => {
  it('reads dependencies from package.json', async () => {
    const dir = await makeTempDir();
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ dependencies: { '@nestjs/core': '11.0.0' } })
    );
    expect((await resolveProjectAdapter(dir)).slug).toBe('nestjs');
  });

  it('uses the Node adapter without a readable package.json', async () => {
    const dir = await makeTempDir();
    expect(await resolveProjectAdapter(dir)).toBe(nodeAdapter);
    await writeFile(join(dir, 'package.json'), '{ not json');
    expect(await resolveProjectAdapter(dir)).toBe(nodeAdapter);
  });
});

describe('getFrameworkPreset', () => {
  it('reads config.framework, then projectSettings.framework', () => {
    expect(getFrameworkPreset({ framework: 'hono' })).toBe('hono');
    expect(getFrameworkPreset({ projectSettings: { framework: 'node' } })).toBe(
      'node'
    );
    expect(getFrameworkPreset({ framework: null })).toBeUndefined();
    expect(getFrameworkPreset(undefined)).toBeUndefined();
  });
});

describe('nodeAdapter', () => {
  it('keeps the framework-agnostic defaults', () => {
    expect(nodeAdapter.entrypoint).toEqual({
      filenames: [
        'app',
        'index',
        'server',
        'main',
        'src/app',
        'src/index',
        'src/server',
        'src/main',
      ],
    });
    expect(nodeAdapter.entrypoint.importPattern).toBeUndefined();
    expect(nodeAdapter.prebuilt).toEqual({
      outputDirectories: ['dist', 'build', 'output'],
    });
    expect(nodeAdapter.typecheck).toBe('unless-build-command');
    expect(nodeAdapter.detect).toBeUndefined();
    expect(nodeAdapter.bundleImport).toBeUndefined();
    expect(nodeAdapter.introspect).toBeUndefined();
  });

  it('runs vercel dev with tsx', async () => {
    expect(await getDevImportLoader(nodeAdapter, '/project')).toBe(
      tsxImportLoader()
    );
    expect(tsxImportLoader()).toMatch(/^file:\/\/.*tsx/);
  });
});

describe('framework adapters', () => {
  const bySlug = Object.fromEntries(
    FRAMEWORK_ADAPTERS.map(adapter => [adapter.slug, adapter])
  ) as Record<string, BackendAdapter>;

  it('inherits the Node defaults for every stage they do not override', async () => {
    for (const adapter of FRAMEWORK_ADAPTERS) {
      expect(adapter.prebuilt).toEqual(nodeAdapter.prebuilt);
      expect(adapter.typecheck).toBe('unless-build-command');
      expect(await getDevImportLoader(adapter, '/project')).toBe(
        tsxImportLoader()
      );
    }
  });

  it('use the wrapper-builder filename order', () => {
    const frameworkOrder = [
      'app',
      'index',
      'server',
      'src/app',
      'src/index',
      'src/server',
      'main',
      'src/main',
    ];
    for (const slug of ['express', 'hono', 'elysia', 'fastify', 'koa', 'h3']) {
      expect(bySlug[slug].entrypoint.filenames).toEqual(frameworkOrder);
    }
    expect(bySlug.nestjs.entrypoint.filenames).toEqual([
      'src/main',
      'src/app',
      'src/index',
      'src/server',
      'main',
      'app',
      'index',
      'server',
    ]);
  });

  it('require the entrypoint to import the framework package', () => {
    const matches = (slug: string, source: string) =>
      source.match(bySlug[slug].entrypoint.importPattern!) !== null;
    expect(matches('express', `import express from 'express'`)).toBe(true);
    expect(matches('express', `const express = require("express")`)).toBe(true);
    expect(matches('express', `const m = await import('express')`)).toBe(true);
    expect(matches('express', `import x from 'express-session'`)).toBe(false);
    expect(
      matches('nestjs', `import { NestFactory } from '@nestjs/core'`)
    ).toBe(true);
    expect(matches('nestjs', `import express from 'express'`)).toBe(false);
  });

  it('only Hono introspects routes', () => {
    expect(bySlug.hono.introspect).toBe(introspection);
    for (const adapter of FRAMEWORK_ADAPTERS) {
      if (adapter.slug !== 'hono') {
        expect(adapter.introspect).toBeUndefined();
      }
    }
  });
});

describe('importsPackage', () => {
  it('is safe to reuse with RegExp#test', () => {
    // Adapters keep one pattern for the process, so it must not carry
    // `lastIndex` between calls the way a global regex does.
    const pattern = importsPackage('express');
    const source = `import express from 'express'`;
    expect(pattern.flags).not.toContain('g');
    expect(pattern.test(source)).toBe(true);
    expect(pattern.test(source)).toBe(true);
  });

  it('matches subpath imports only when asked', () => {
    const exact = importsPackage('@scope/core');
    const withSubpaths = importsPackage('@scope/core', { subpaths: true });
    const source = `import { Ignitor } from '@scope/core/ignitor'`;
    expect(source.match(exact)).toBeNull();
    expect(source.match(withSubpaths)).not.toBeNull();
    expect(`import x from '@scope/core'`.match(withSubpaths)).not.toBeNull();
    expect(`import x from '@scope/core-extra'`.match(withSubpaths)).toBeNull();
  });
});

describe('resolveBundleAdapter', () => {
  it('maps the framework the bundle imports to its adapter', () => {
    expect(resolveBundleAdapter('hono')?.slug).toBe('hono');
    expect(resolveBundleAdapter('express')?.slug).toBe('express');
    // The bundle step never reports NestJS: apps import `@nestjs/core`.
    expect(resolveBundleAdapter('nestjs')).toBeUndefined();
    expect(resolveBundleAdapter('')).toBeUndefined();
    expect(resolveBundleAdapter(undefined)).toBeUndefined();
  });
});

describe('getTypecheckSkipReason', () => {
  const withBuildCommand = { projectSettings: { buildCommand: 'tsc' } };

  it('skips when a Build Command is configured, by default', () => {
    expect(getTypecheckSkipReason(nodeAdapter, {})).toBeUndefined();
    expect(getTypecheckSkipReason(nodeAdapter, { buildCommand: '  ' })).toBe(
      undefined
    );
    expect(getTypecheckSkipReason(nodeAdapter, withBuildCommand)).toBe(
      'Build Command is configured'
    );
    expect(getTypecheckSkipReason(nodeAdapter, { buildCommand: 'tsc' })).toBe(
      'Build Command is configured'
    );
  });

  it('honors always and never', () => {
    const always = { ...nodeAdapter, typecheck: 'always' as const };
    const never = { ...nodeAdapter, name: 'acme', typecheck: 'never' as const };
    expect(getTypecheckSkipReason(always, withBuildCommand)).toBeUndefined();
    expect(getTypecheckSkipReason(never, {})).toBe('acme handles typechecking');
  });
});

describe('getDevImportLoader', () => {
  const withLoader = (
    importLoader: NonNullable<BackendAdapter['dev']>['importLoader']
  ) =>
    defineAdapter({
      slug: 'acme',
      name: 'acme',
      dev: { importLoader },
    });

  it("uses the adapter's loader, sync or async", async () => {
    expect(
      await getDevImportLoader(
        withLoader(() => 'acme/register'),
        '/project'
      )
    ).toBe('acme/register');
    expect(
      await getDevImportLoader(
        withLoader(async workPath => `${workPath}/loader.mjs`),
        '/project'
      )
    ).toBe('/project/loader.mjs');
  });

  it('falls back to tsx when the loader returns undefined', async () => {
    expect(
      await getDevImportLoader(
        withLoader(() => undefined),
        '/project'
      )
    ).toBe(tsxImportLoader());
    expect(
      await getDevImportLoader(
        withLoader(async () => undefined),
        '/project'
      )
    ).toBe(tsxImportLoader());
  });
});

describe('entrypoint stage', () => {
  it('uses the rules of the adapter it is given', async () => {
    const dir = await makeTempDir();
    await mkdir(join(dir, 'bin'), { recursive: true });
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ dependencies: { express: '5.0.0' } })
    );
    await writeFile(join(dir, 'index.ts'), `import express from 'express'`);
    await writeFile(
      join(dir, 'bin/server.ts'),
      `import { Ignitor } from '@acme/core/ignitor'`
    );

    // Resolved from package.json: the Express rules.
    expect(await findEntrypointOrThrow(dir)).toBe('index.ts');

    const acme = defineAdapter({
      slug: 'acme',
      name: 'acme',
      detect: { dependency: '@acme/core', presets: ['acme'] },
      entrypoint: {
        filenames: ['bin/server'],
        importPattern: importsPackage('@acme/core', { subpaths: true }),
      },
    });
    expect(await findEntrypointOrThrow(dir, { adapter: acme })).toBe(
      'bin/server.ts'
    );
  });

  it('keeps the framework error when no candidate imports the framework', async () => {
    const dir = await makeTempDir();
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ dependencies: { hono: '4.0.0' } })
    );
    await writeFile(join(dir, 'server.ts'), `export default {}`);
    await expect(findEntrypointOrThrow(dir)).rejects.toThrow(
      'No entrypoint found which imports hono. Found possible entrypoint: server.ts'
    );
  });
});
