import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mkdtemp, outputFile, remove, symlink } from 'fs-extra';
import { tmpdir } from 'os';
import { join } from 'path';
import { createStaticBuilder } from '../../src/static-builder';
import { glob, type Files } from '@vercel/build-utils';

// `build()` passes file values through untouched, so plain objects are
// sufficient stand-ins for FileFsRef instances.
function makeFiles(names: string[]): Files {
  return Object.fromEntries(
    names.map(name => [name, { type: 'FileFsRef', fsPath: `/project/${name}` }])
  ) as unknown as Files;
}

describe('createStaticBuilder() build', () => {
  const { build } = createStaticBuilder([]);

  test('excludes nested .env files inside outputDirectory', async () => {
    const { output } = await build({
      entrypoint: 'dist/**/*',
      files: makeFiles([
        'dist/index.html',
        'dist/.env',
        'dist/.env.local',
        'dist/.env.production',
      ]),
      workPath: '/project',
      config: { zeroConfig: true, outputDirectory: 'dist' },
    } as any);
    expect(Object.keys(output).sort()).toEqual(['index.html']);
  });

  test('excludes nested default-excluded files inside outputDirectory', async () => {
    const { output } = await build({
      entrypoint: 'dist/**/*',
      files: makeFiles([
        'dist/index.html',
        'dist/package.json',
        'dist/.gitignore',
        'dist/vercel.json',
        'dist/.git/config',
        'dist/node_modules/pkg/index.js',
      ]),
      workPath: '/project',
      config: { zeroConfig: true, outputDirectory: 'dist' },
    } as any);
    expect(Object.keys(output).sort()).toEqual(['index.html']);
  });

  test('still excludes root-level sensitive files without outputDirectory', async () => {
    const { output } = await build({
      entrypoint: '**/*',
      files: makeFiles(['index.html', '.env', '.env.local', 'vercel.json']),
      workPath: '/project',
      config: { zeroConfig: true },
    } as any);
    expect(Object.keys(output).sort()).toEqual(['index.html']);
  });

  test('does not strip prefix from files outside outputDirectory', async () => {
    const { output } = await build({
      files: makeFiles(['dist/index.html', 'other/asset.txt']),
      workPath: '/project',
      config: { zeroConfig: true, outputDirectory: 'dist' },
    } as any);
    expect(Object.keys(output).sort()).toEqual([
      'index.html',
      'other/asset.txt',
    ]);
  });

  test('entrypoint matching still applies to the project-relative path', async () => {
    const { output } = await build({
      entrypoint: 'dist/**/*',
      files: makeFiles(['dist/index.html', 'secret.txt']),
      workPath: '/project',
      config: { zeroConfig: true, outputDirectory: 'dist' },
    } as any);
    expect(Object.keys(output).sort()).toEqual(['index.html']);
  });
});

describe('createStaticBuilder() excludeFiles', () => {
  const { build } = createStaticBuilder([]);

  async function run(
    names: string[],
    config: Record<string, unknown>,
    entrypoint = 'dist/**/*'
  ) {
    const { output } = await build({
      entrypoint,
      files: makeFiles(names),
      workPath: '/project',
      config: { zeroConfig: true, outputDirectory: 'dist', ...config },
    } as any);
    return Object.keys(output).sort();
  }

  test('excludeFiles matches the project-relative path', async () => {
    expect(
      await run(
        ['dist/index.html', 'dist/drafts/a.html', 'dist/drafts/b.html'],
        {
          excludeFiles: 'dist/drafts/**',
        }
      )
    ).toEqual(['index.html']);
  });

  test('excludeFiles does not match the published path', async () => {
    expect(
      await run(['dist/index.html', 'dist/drafts/a.html'], {
        excludeFiles: 'drafts/**',
      })
    ).toEqual(['drafts/a.html', 'index.html']);
  });

  test('excludeFiles accepts an array of patterns', async () => {
    expect(
      await run(['dist/index.html', 'dist/a.map', 'dist/notes.md'], {
        excludeFiles: ['dist/**/*.map', 'dist/*.md'],
      })
    ).toEqual(['index.html']);
  });

  test('excludeFiles matches dotfiles', async () => {
    expect(
      await run(['dist/index.html', 'dist/.well-known/secret.txt'], {
        excludeFiles: 'dist/**/*.txt',
      })
    ).toEqual(['index.html']);
  });

  test('a bare directory pattern does not exclude its contents', async () => {
    expect(
      await run(['dist/index.html', 'dist/drafts/a.html'], {
        excludeFiles: 'dist/drafts',
      })
    ).toEqual(['drafts/a.html', 'index.html']);
  });

  test('excludeFiles applies to a single-file entrypoint', async () => {
    // Legacy `builds` and `vercel dev` invoke the builder once per file.
    expect(
      await run(
        ['dist/index.html', 'dist/drafts/a.html'],
        { excludeFiles: 'dist/drafts/**' },
        'dist/drafts/a.html'
      )
    ).toEqual([]);
  });

  test('no change when excludeFiles is unset', async () => {
    expect(
      await run(['dist/index.html', 'dist/a.css', 'other.txt'], {})
    ).toEqual(['a.css', 'index.html']);
  });
});

describe('static publishing with daemon sources', () => {
  let project: string;
  beforeEach(async () => {
    project = await mkdtemp(join(tmpdir(), 'static-daemons-'));
    for (const file of [
      'Dockerfile',
      'index.html',
      'backend/Dockerfile',
      'backend/server.py',
      'public/index.html',
    ]) {
      await outputFile(join(project, file), file);
    }
  });
  afterEach(async () => {
    await remove(project);
  });

  async function run(daemonRoot: string, outputDirectory = '') {
    return createStaticBuilder([]).build({
      entrypoint: outputDirectory ? `${outputDirectory}/**` : '**',
      files: await glob('**', project),
      workPath: project,
      config: { zeroConfig: true, outputDirectory },
      meta: {
        daemonContext: {
          projectRoot: project,
          daemons: {
            worker: {
              root: daemonRoot,
              entrypoint: 'Dockerfile',
              instances: {},
            },
          },
        },
      },
    });
  }

  test('excludes nested daemon files from implicit root publishing', async () => {
    const result = await run('backend');
    expect(Object.keys(result.output)).not.toContain('backend/server.py');
    expect(Object.keys(result.output)).not.toContain('backend/Dockerfile');
    expect(Object.keys(result.output)).toContain('index.html');
  });
  test('rejects outputDirectory equal to the daemon root', async () => {
    await expect(run('backend', 'backend')).rejects.toMatchObject({
      code: 'INVALID_DAEMON_ROOT',
    });
  });
  test('rejects root publishing with a root daemon', async () => {
    await expect(run('.')).rejects.toMatchObject({
      code: 'INVALID_DAEMON_ROOT',
    });
  });
  test('allows public output in a shared context but excludes source symlinks', async () => {
    await symlink(
      join(project, 'backend/server.py'),
      join(project, 'public/server.txt')
    );
    const result = await run('.', 'public');
    expect(Object.keys(result.output)).toEqual(['index.html']);
  });
});

describe('static publishing with other services', () => {
  let project: string;
  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    project = await mkdtemp(join(tmpdir(), 'static-services-'));
    for (const file of [
      'index.html',
      'assets/app.css',
      'server/index.ts',
      'server/package.json',
      'pysvc/main.py',
      'pysvc/requirements.txt',
      'public/index.html',
    ]) {
      await outputFile(join(project, file), file);
    }
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await remove(project);
  });

  async function run(services: Record<string, string>, outputDirectory = '') {
    return createStaticBuilder([]).build({
      entrypoint: outputDirectory ? `${outputDirectory}/**` : '**',
      files: await glob('**', project),
      workPath: project,
      config: { zeroConfig: true, outputDirectory },
      service: { name: 'web' },
      meta: {
        servicesContext: {
          projectRoot: project,
          services: Object.entries(services).map(([name, root]) => ({
            name,
            root,
          })),
        },
      },
    } as any);
  }

  test('a root static service does not publish other services (BE-563)', async () => {
    const result = await run({ web: '.', server: 'server', pysvc: 'pysvc' });
    expect(Object.keys(result.output).sort()).toEqual([
      'assets/app.css',
      'index.html',
      'public/index.html',
    ]);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      'Warning: Service "web" skipped static files in "." that are under the roots of other services: "server" (server), "pysvc" (pysvc). To publish them, copy them into a separate output directory.'
    );
  });

  test('rejects publishing a root shared with another service', async () => {
    await expect(run({ web: '.', api: '.' })).rejects.toMatchObject({
      code: 'INVALID_SERVICE_ROOT',
      message:
        'Service "web" publishes "." as static files, but that is the root directory of service "api". Set outputDirectory to a directory that contains only static files.',
    });
  });

  test('an outputDirectory inside a shared root is published', async () => {
    const result = await run({ web: '.', api: '.' }, 'public');
    expect(Object.keys(result.output)).toEqual(['index.html']);
    expect(console.warn).not.toHaveBeenCalled();
  });
});

describe('createStaticBuilder() published files', () => {
  // Regular assets plus the project files static builders treat specially.
  const PROJECT_FILES = [
    'index.html',
    'assets/app.css',
    '.env',
    '.env.production',
    '.envrc',
    '.git/config',
    'node_modules/x/index.js',
    '.vercel/project.json',
    '.vercel_build_output/notes.txt',
    'package.json',
    'package-lock.json',
    'yarn.lock',
    'bun.lock',
    '.gitignore',
    '.dockerignore',
    '.containerignore',
    'app/.dockerignore',
    'assets/.containerignore',
    'README.md',
    'vercel.json',
    'vercel.ts',
    'now.json',
    '.vercelignore',
    'api/hello.js',
    'middleware.ts',
    'mw/proxy.ts',
    'app/README.md',
    'build.sh',
  ];

  test('publishes the project root', async () => {
    const { build } = createStaticBuilder(['ts', 'mts', 'js', 'mjs', 'cjs']);
    const { output } = await build({
      entrypoint: '**',
      files: makeFiles(PROJECT_FILES),
      workPath: '/project',
      config: {},
    } as any);
    expect(Object.keys(output).sort()).toEqual([
      'api/hello.js',
      'app/README.md',
      'assets/app.css',
      'build.sh',
      'index.html',
      'middleware.ts',
      'mw/proxy.ts',
    ]);
  });
});
