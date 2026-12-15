import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import fs from 'fs-extra';
import { join } from 'path';
import {
  type AfterCacheBypassRule,
  getWriteableDirectory,
} from '@vercel/build-utils';
import build from '../../src/commands/build';
import { client } from '../mocks/client';
import { defaultProject, useProject } from '../mocks/project';
import { useTeams } from '../mocks/team';
import { useUser } from '../mocks/user';
import { execSync } from 'child_process';
import * as linkModule from '../../src/util/projects/link';
import { detectBuilders } from '@vercel/fs-detectors';
import { copyFixture, fixture, flakey } from './helpers';

vi.setConfig({ testTimeout: 6 * 60 * 1000 });

describe.skipIf(flakey)('build (config and flags)', () => {
  beforeEach(() => {
    delete process.env.__VERCEL_BUILD_RUNNING;
    delete process.env.VERCEL_TRACING_DISABLE_AUTOMATIC_FETCH_INSTRUMENTATION;
  });

  describe('should find packages with different main/module/browser keys', function () {
    let output: string;

    beforeAll(async function () {
      delete process.env.__VERCEL_BUILD_RUNNING;

      const cwd = fixture('import-from-main-keys');
      output = join(cwd, '.vercel/output');

      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      const functions = await fs.readdir(join(output, 'functions/api'));
      const sortedFunctions = functions.sort();
      expect(sortedFunctions).toEqual([
        'prefer-browser.func',
        'prefer-main.func',
        'prefer-module.func',
        'use-browser.func',
        'use-classic.func',
        'use-main.func',
        'use-module.func',
      ]);
    });

    it('use-classic', async function () {
      const packageDir = join(
        output,
        'functions/api',
        'use-classic.func',
        'packages',
        'only-classic'
      );
      const packageDistFiles = await fs.readdir(packageDir);
      expect(packageDistFiles).toContain('index.js');
    });

    it('use-main', async function () {
      const packageDir = join(
        output,
        'functions/api',
        'use-main.func',
        'packages',
        'only-main'
      );
      const packageDistFiles = await fs.readdir(packageDir);
      expect(packageDistFiles).toContain('dist-main.js');
    });

    it('use-module', async function () {
      const packageDir = join(
        output,
        'functions/api',
        'use-module.func',
        'packages',
        'only-module'
      );
      const packageDistFiles = await fs.readdir(packageDir);
      expect(packageDistFiles).toContain('dist-module.js');
    });

    it('use-browser', async function () {
      const packageDir = join(
        output,
        'functions/api',
        'use-browser.func',
        'packages',
        'only-browser'
      );
      const packageDistFiles = await fs.readdir(packageDir);
      expect(packageDistFiles).toContain('dist-browser.js');
    });

    it('prefer-browser', async function () {
      const packageDir = join(
        output,
        'functions/api',
        'prefer-browser.func',
        'packages',
        'prefer-browser'
      );
      const packageDistFiles = await fs.readdir(packageDir);
      expect(packageDistFiles).toContain('dist-browser.js');
    });

    it('prefer-main', async function () {
      const packageDir = join(
        output,
        'functions/api',
        'prefer-main.func',
        'packages',
        'prefer-main'
      );
      const packageDistFiles = await fs.readdir(packageDir);
      expect(packageDistFiles).toContain('dist-main.js');
    });

    it('prefer-module', async function () {
      const packageDir = join(
        output,
        'functions/api',
        'prefer-module.func',
        'packages',
        'prefer-module'
      );
      const packageDistFiles = await fs.readdir(packageDir);
      expect(packageDistFiles).toContain('dist-module.js');
    });
  });

  it('should use --local-config over default vercel.json', async () => {
    const cwd = fixture('local-config');
    const output = join(cwd, '.vercel/output');
    client.cwd = cwd;
    let exitCode = await build(client);
    delete process.env.__VERCEL_BUILD_RUNNING;
    expect(exitCode).toEqual(0);

    let config = await fs.readJSON(join(output, 'config.json'));
    expect(config.routes).toContainEqual({
      src: '^/another-main$',
      dest: '/main.html',
    });
    expect(config.routes).not.toContainEqual({
      src: '^/another-test$',
      dest: '/test.html',
    });

    client.localConfigPath = 'vercel-test.json';
    exitCode = await build(client);
    expect(exitCode).toEqual(0);

    config = await fs.readJSON(join(output, 'config.json'));
    expect(config.routes).not.toContainEqual({
      src: '^/another-main$',
      dest: '/main.html',
    });
    expect(config.routes).toContainEqual({
      src: '^/another-test$',
      dest: '/test.html',
    });
  });

  it('should build Storybook project and ignore middleware', async () => {
    const cwd = fixture('storybook-with-middleware');
    const output = join(cwd, '.vercel/output');
    try {
      client.cwd = cwd;
      process.env.STORYBOOK_DISABLE_TELEMETRY = '1';
      execSync('npm install');

      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      // `builds.json` says that "@vercel/static" was run
      const builds = await fs.readJSON(join(output, 'builds.json'));
      expect(builds).toMatchObject({
        target: 'preview',
        builds: [
          {
            require: '@vercel/static-build',
            apiVersion: 2,
            src: 'package.json',
            use: '@vercel/static-build',
          },
        ],
      });

      const files = await fs.readdir(output);
      // we should NOT see `functions` because that means `middleware.ts` was processed
      expect(files.sort()).toEqual([
        'builds.json',
        'config.json',
        'diagnostics',
        'static',
      ]);
    } finally {
      delete process.env.STORYBOOK_DISABLE_TELEMETRY;
    }
  });

  it('should error if .npmrc exists containing use-node-version', async () => {
    const cwd = fixture('npmrc-use-node-version');
    client.cwd = cwd;
    client.setArgv('build');
    const exitCodePromise = build(client);
    await expect(client.stderr).toOutput(
      'Error: [BUILD_FAILED] Detected unsupported'
    );
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "build"').toEqual(1);
  });

  it('should ignore `.env` for static site', async () => {
    const cwd = fixture('static-env');
    const output = join(cwd, '.vercel/output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toEqual(0);

    expect(fs.existsSync(join(output, 'static', 'index.html'))).toBe(true);
    expect(fs.existsSync(join(output, 'static', '.env'))).toBe(false);
  });

  it('should respect `.vercelignore` for Build Output API', async () => {
    const cwd = fixture('static-with-ignore');
    const output = join(cwd, '.vercel/output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toEqual(0);

    const staticFiles = await fs.readdir(join(output, 'static'));
    expect(staticFiles).toEqual(['index.html']);
    expect(fs.existsSync(join(output, 'static', 'foo.html'))).toBe(false);
    expect(fs.existsSync(join(output, 'static', 'build.log'))).toBe(false);
    expect(fs.existsSync(join(output, 'static', 'temp'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'should apply routes from `.vercel/routes.json` for backend frameworks',
    async () => {
      const cwd = fixture('express-with-routes-json');
      const output = join(cwd, '.vercel/output');

      try {
        client.cwd = cwd;
        const exitCode = await build(client);
        expect(exitCode).toEqual(0);

        // `config.json` should include routes from `.vercel/routes.json`
        const config = await fs.readJSON(join(output, 'config.json'));
        expect(config).toMatchObject({
          version: 3,
          routes: [
            { handle: 'filesystem' },
            {
              src: expect.stringMatching(/^\^.*users.*\$$/),
              dest: '/users/:id',
              methods: ['GET'],
            },
            {
              src: expect.stringMatching(/^\^.*api.*posts.*\$$/),
              dest: '/api/posts/:postId',
              methods: ['GET'],
            },
            {
              src: '/(.*)',
              dest: '/',
            },
          ],
        });

        // "functions" directory should have the express function
        const functions = await fs.readdir(join(output, 'functions'));
        expect(functions).toContain('index.func');
      } finally {
        delete process.env.VERCEL_EXPERIMENTAL_ROUTES_JSON;
      }
    }
  );

  it('should build with `repo.json` link', async () => {
    const cwd = fixture('../../monorepo-link');

    useUser();
    useTeams('team_dummy');

    // "blog" app
    useProject({
      ...defaultProject,
      id: 'QmScb7GPQt6gsS',
      name: 'monorepo-blog',
      rootDirectory: 'blog',
      outputDirectory: 'dist',
      framework: null,
    });
    let output = join(cwd, 'blog/.vercel/output');
    client.cwd = join(cwd, 'blog');
    client.setArgv('build', '--yes');
    let exitCode = await build(client);
    expect(exitCode).toEqual(0);
    delete process.env.__VERCEL_BUILD_RUNNING;

    let files = await fs.readdir(join(output, 'static'));
    expect(files.sort()).toEqual(['index.txt']);
    expect(
      (await fs.readFile(join(output, 'static/index.txt'), 'utf8')).trim()
    ).toEqual('blog');

    // "dashboard" app
    useProject({
      ...defaultProject,
      id: 'QmbKpqpiUqbcke',
      name: 'monorepo-dashboard',
      rootDirectory: 'dashboard',
      outputDirectory: 'dist',
      framework: null,
    });
    output = join(cwd, 'dashboard/.vercel/output');
    client.cwd = join(cwd, 'dashboard');
    client.setArgv('build', '--yes');
    exitCode = await build(client);
    expect(exitCode).toEqual(0);
    delete process.env.__VERCEL_BUILD_RUNNING;

    files = await fs.readdir(join(output, 'static'));
    expect(files.sort()).toEqual(['index.txt']);
    expect(
      (await fs.readFile(join(output, 'static/index.txt'), 'utf8')).trim()
    ).toEqual('dashboard');

    // "marketing" app
    useProject({
      ...defaultProject,
      id: 'QmX6P93ChNDoZP',
      name: 'monorepo-marketing',
      accountId: 'team_dummy',
      rootDirectory: 'marketing',
      outputDirectory: 'dist',
      framework: null,
    });
    output = join(cwd, 'marketing/.vercel/output');
    client.cwd = join(cwd, 'marketing');
    client.setArgv('build', '--yes');
    exitCode = await build(client);
    expect(exitCode).toEqual(0);
    delete process.env.__VERCEL_BUILD_RUNNING;

    files = await fs.readdir(join(output, 'static'));
    expect(files.sort()).toEqual(['index.txt']);
    expect(
      (await fs.readFile(join(output, 'static/index.txt'), 'utf8')).trim()
    ).toEqual('marketing');

    // Explicit scope resolves the project through the API, then recovers the
    // matching repo link so the build still runs from the selected directory.
    client.config.currentTeam = 'team_dummy';
    client.cwd = join(cwd, 'marketing');
    client.setArgv(
      'build',
      '--project=monorepo-marketing',
      '--scope=team-dummy',
      '--yes'
    );
    exitCode = await build(client);
    expect(exitCode).toEqual(0);
    delete process.env.__VERCEL_BUILD_RUNNING;

    files = await fs.readdir(join(output, 'static'));
    expect(files.sort()).toEqual(['index.txt']);
    expect(
      (await fs.readFile(join(output, 'static/index.txt'), 'utf8')).trim()
    ).toEqual('marketing');
  });

  it('should write to flags.json', async () => {
    const cwd = fixture('with-flags');
    const output = join(cwd, '.vercel', 'output');

    client.cwd = cwd;
    client.setArgv('build', '--yes');

    const exitCode = await build(client);
    expect(exitCode).toEqual(0);

    expect(fs.existsSync(join(output, 'flags.json'))).toBe(true);
    expect(fs.readJSONSync(join(output, 'flags.json'))).toEqual({
      definitions: {
        'my-next-flag': {
          options: [{ value: true }, { value: false }],
        },
      },
    });
  });

  describe('afterCacheBypass', () => {
    const rules: AfterCacheBypassRule[] = [
      {
        name: 'HTML Limited Bots',
        hasAll: [
          {
            type: 'request.header',
            key: 'user-agent',
            value: {
              re: '.*(?:[\\w-]+-Google|Google-[\\w-]+|googleweblight).*',
            },
          },
          {
            type: 'cache.response.header',
            key: 'x-next-prelude-metadata',
            value: { eq: '0' },
          },
        ],
      },
    ];

    describe.each(['root', 'service'])('%s config', scope => {
      it.each([
        { name: 'rules', afterCacheBypass: rules },
        { name: 'an empty array', afterCacheBypass: [] },
        { name: 'an omitted property', afterCacheBypass: undefined },
      ])('preserves $name', async ({ afterCacheBypass }) => {
        const cwd = await getWriteableDirectory();
        const projectDir = scope === 'root' ? cwd : join(cwd, 'web');
        await fs.outputJSON(join(cwd, '.vercel', 'project.json'), {
          orgId: '.',
          projectId: '.',
          settings: { framework: null, installCommand: '' },
        });
        await fs.outputJSON(join(projectDir, 'package.json'), {
          private: true,
          scripts: { build: 'node build.mjs' },
        });
        await fs.writeJSON(join(projectDir, 'output-config.json'), {
          version: 3,
          afterCacheBypass,
        });
        await fs.writeFile(
          join(projectDir, 'build.mjs'),
          [
            `import fs from 'node:fs';`,
            `const out = '.vercel/output';`,
            `fs.mkdirSync(out + '/static', { recursive: true });`,
            `fs.writeFileSync(out + '/static/index.html', 'ok');`,
            `fs.copyFileSync('output-config.json', out + '/config.json');`,
          ].join('\n')
        );
        if (scope === 'service') {
          await fs.writeJSON(join(cwd, 'vercel.json'), {
            services: {
              web: {
                root: 'web',
                framework: 'vite',
                buildCommand: 'node build.mjs',
              },
            },
          });
        }

        client.cwd = cwd;
        expect(await build(client)).toBe(0);

        const output = join(cwd, '.vercel', 'output');
        const configPath =
          scope === 'root'
            ? join(output, 'config.json')
            : join(output, 'services', 'web', 'config.json');
        const config = await fs.readJSON(configPath);
        expect(config.afterCacheBypass).toEqual(afterCacheBypass);
        if (scope === 'service') {
          const rootConfig = await fs.readJSON(join(output, 'config.json'));
          expect(rootConfig).not.toHaveProperty('afterCacheBypass');
        }
      });
    });
  });

  it('should merge routes, overrides, and afterCacheBypass from multiple Build Output API builders', async () => {
    const cwd = fixture('multi-build-output-config');
    const output = join(cwd, '.vercel/output');

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toEqual(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config).toMatchObject({
      version: 3,
      routes: expect.arrayContaining([
        expect.objectContaining({ src: '^/first/?$', dest: '/first' }),
        expect.objectContaining({ src: '^/second/?$', dest: '/second' }),
      ]),
      overrides: {
        'static/first.txt': { path: 'static/first.txt' },
        'static/second.txt': { path: 'static/second.txt' },
      },
      afterCacheBypass: ['first', 'second'].map(name => ({
        name,
        hasAll: [{ type: 'request.header', key: `x-bypass-${name}` }],
      })),
    });
  });

  describe('flags-definitions', () => {
    const FLAGS_DATAFILE_URL = 'https://flags.vercel.com/v1/datafile';
    const spyOnFetch = () => vi.spyOn(globalThis, 'fetch');
    let fetchSpy: ReturnType<typeof spyOnFetch>;

    const findDefinitionsDir = (dir: string) =>
      join(dir, 'node_modules', '@vercel', 'flags-definitions');

    const definitionsDirs = [findDefinitionsDir(fixture('with-vercel-flags'))];

    const getFetchUrl = (
      input: Parameters<typeof globalThis.fetch>[0]
    ): string => {
      if (typeof input === 'string') {
        return input;
      }
      return input instanceof URL ? input.href : input.url;
    };

    const flagsFetchCalls = () =>
      fetchSpy.mock.calls.filter(
        ([input]) => getFetchUrl(input) === FLAGS_DATAFILE_URL
      );

    beforeEach(() => {
      fetchSpy = spyOnFetch();
      fetchSpy.mockImplementation(async input => {
        const url = getFetchUrl(input);
        if (url === FLAGS_DATAFILE_URL) {
          return new Response(JSON.stringify({ flags: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        throw new Error(`Unexpected fetch call: ${url}`);
      });
    });

    afterEach(() => {
      for (const definitionsDir of definitionsDirs) {
        fs.removeSync(definitionsDir);
      }
      fetchSpy.mockRestore();
      vi.resetAllMocks();
      vi.unstubAllEnvs();
    });

    it('embeds definitions with OIDC when project metadata enables Flags without SDK packages', async () => {
      const cwd = await getWriteableDirectory();
      try {
        await fs.outputJSON(join(cwd, '.vercel', 'project.json'), {
          orgId: '.',
          projectId: '.',
          settings: {
            framework: null,
            installCommand: '',
            vercelFlags: { enabledAt: 1700000000000 },
          },
        });
        await fs.writeFile(join(cwd, 'index.html'), 'hello');
        vi.stubEnv('FLAGS', undefined);
        vi.stubEnv(
          'VERCEL_OIDC_TOKEN',
          'faketoken.eyJzdWIiOiIxMjM0NTY3ODkwIiwiaWF0IjoxNTE2MjM5MDIyLCJwcm9qZWN0X2lkIjoicHJvamVjdF9pZCJ9.signature'
        );
        client.cwd = cwd;
        client.setArgv('build', '--yes');

        await expect(build(client)).resolves.toBe(0);
        expect(flagsFetchCalls()).toHaveLength(1);
        expect(fs.existsSync(join(findDefinitionsDir(cwd), 'index.js'))).toBe(
          true
        );
      } finally {
        await fs.remove(cwd);
      }
    });

    it('should emit flags-definitions module with SDK key', async () => {
      vi.stubEnv('FLAGS', 'vf_server_test_fake_sdk_key_for_testing');

      client.cwd = copyFixture('static');
      const definitionsDir = findDefinitionsDir(client.cwd);
      client.setArgv('build', '--yes');

      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      expect(flagsFetchCalls()).toHaveLength(1);
      expect(fs.existsSync(join(definitionsDir, 'index.js'))).toBe(true);
      expect(fs.existsSync(join(definitionsDir, 'index.d.ts'))).toBe(true);
      expect(fs.existsSync(join(definitionsDir, 'package.json'))).toBe(true);
      const pkg = await fs.readJSON(join(definitionsDir, 'package.json'));
      expect(pkg.name).toBe('@vercel/flags-definitions');
      const indexJs = await fs.readFile(
        join(definitionsDir, 'index.js'),
        'utf8'
      );
      expect(indexJs).toContain('export function get(key)');
    });

    it('should not emit flags-definitions module without SDK key and flags dependencies', async () => {
      client.cwd = copyFixture('static');
      const definitionsDir = findDefinitionsDir(client.cwd);
      client.setArgv('build', '--yes');

      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      expect(flagsFetchCalls()).toHaveLength(0);
      expect(fs.existsSync(join(definitionsDir, 'index.js'))).toBe(false);
    });

    it('should not emit flags-definitions module with SDK key when VERCEL_FLAGS_DISABLE_DEFINITION_EMBEDDING=1', async () => {
      vi.stubEnv('FLAGS', 'vf_server_test_fake_sdk_key_for_testing');
      vi.stubEnv('VERCEL_FLAGS_DISABLE_DEFINITION_EMBEDDING', '1');

      client.cwd = fixture('with-vercel-flags');
      const definitionsDir = findDefinitionsDir(client.cwd);
      client.setArgv('build', '--yes');

      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      expect(flagsFetchCalls()).toHaveLength(0);
      expect(fs.existsSync(join(definitionsDir, 'index.js'))).toBe(false);
    });

    it('should emit flags-definitions module with SDK key when VERCEL_FLAGS_EMBED_DEFINITIONS=force-on', async () => {
      vi.stubEnv('FLAGS', 'vf_server_test_fake_sdk_key_for_testing');
      vi.stubEnv('VERCEL_FLAGS_EMBED_DEFINITIONS', 'force-on');

      client.cwd = copyFixture('static');
      const definitionsDir = findDefinitionsDir(client.cwd);
      client.setArgv('build', '--yes');

      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      expect(flagsFetchCalls()).toHaveLength(1);
      expect(fs.existsSync(join(definitionsDir, 'index.js'))).toBe(true);
    });

    it('should not emit flags-definitions module with SDK key when VERCEL_FLAGS_EMBED_DEFINITIONS=force-off', async () => {
      vi.stubEnv('FLAGS', 'vf_server_test_fake_sdk_key_for_testing');
      vi.stubEnv('VERCEL_FLAGS_EMBED_DEFINITIONS', 'force-off');

      client.cwd = copyFixture('static');
      const definitionsDir = findDefinitionsDir(client.cwd);
      client.setArgv('build', '--yes');

      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      expect(flagsFetchCalls()).toHaveLength(0);
      expect(fs.existsSync(join(definitionsDir, 'index.js'))).toBe(false);
    });

    it('should emit flags-definitions module with OIDC when VERCEL_FLAGS_EMBED_DEFINITIONS=force-on', async () => {
      vi.stubEnv(
        'VERCEL_OIDC_TOKEN',
        'faketoken.eyJzdWIiOiIxMjM0NTY3ODkwIiwiaWF0IjoxNTE2MjM5MDIyLCJwcm9qZWN0X2lkIjoicHJvamVjdF9pZCJ9.signature'
      );
      vi.stubEnv('VERCEL_FLAGS_EMBED_DEFINITIONS', 'force-on');

      client.cwd = fixture('with-vercel-flags');
      const definitionsDir = findDefinitionsDir(client.cwd);
      client.setArgv('build', '--yes');

      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      expect(flagsFetchCalls()).toHaveLength(1);
      expect(fs.existsSync(join(definitionsDir, 'index.js'))).toBe(true);
    });

    it('should not emit flags-definitions module with OIDC when VERCEL_FLAGS_EMBED_DEFINITIONS=force-off', async () => {
      vi.stubEnv(
        'VERCEL_OIDC_TOKEN',
        'faketoken.eyJzdWIiOiIxMjM0NTY3ODkwIiwiaWF0IjoxNTE2MjM5MDIyLCJwcm9qZWN0X2lkIjoicHJvamVjdF9pZCJ9.signature'
      );
      vi.stubEnv('VERCEL_FLAGS_EMBED_DEFINITIONS', 'force-off');

      client.cwd = fixture('with-vercel-flags');
      const definitionsDir = findDefinitionsDir(client.cwd);
      client.setArgv('build', '--yes');

      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      expect(flagsFetchCalls()).toHaveLength(0);
      expect(fs.existsSync(join(definitionsDir, 'index.js'))).toBe(false);
    });

    it('should emit flags-definitions module with OIDC and flags dependencies', async () => {
      vi.stubEnv('FLAGS', undefined);
      vi.stubEnv(
        'VERCEL_OIDC_TOKEN',
        'faketoken.eyJzdWIiOiIxMjM0NTY3ODkwIiwiaWF0IjoxNTE2MjM5MDIyLCJwcm9qZWN0X2lkIjoicHJvamVjdF9pZCJ9.signature'
      );

      client.cwd = fixture('with-vercel-flags');
      const definitionsDir = findDefinitionsDir(client.cwd);
      client.setArgv('build', '--yes');

      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      expect(flagsFetchCalls()).toHaveLength(1);
      expect(fs.existsSync(join(definitionsDir, 'index.js'))).toBe(true);
    });
  });

  it('should not apply framework `defaultRoutes` when build command outputs Build Output API', async () => {
    const cwd = fixture('build-output-api-with-api-dir');
    const output = join(cwd, '.vercel/output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toEqual(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config).toMatchInlineSnapshot(`
      {
        "crons": [],
        "daemons": {},
        "routes": [
          {
            "handle": "filesystem",
          },
          {
            "src": "^/api(/.*)?$",
            "status": 404,
          },
          {
            "handle": "error",
          },
          {
            "dest": "/404.html",
            "src": "^(?!/api).*$",
            "status": 404,
          },
          {
            "handle": "miss",
          },
          {
            "check": true,
            "dest": "/api/$1",
            "src": "^/api/(.+)(?:\\.(?:js))$",
          },
        ],
        "version": 3,
      }
    `);
  });

  it('should detect framework version in monorepo app', async () => {
    const cwd = fixture('monorepo');
    const output = join(cwd, '.vercel/output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toEqual(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(typeof config.framework.version).toEqual('string');
  });

  it.each([
    '0',
    '1',
  ])('should detect framework from the monorepo app containing the output directory with NEXT_ENABLE_ADAPTER=%s', async nextEnableAdapter => {
    process.env.NEXT_ENABLE_ADAPTER = nextEnableAdapter;

    try {
      const cwd = fixture('monorepo-nested-output-framework');
      const output = join(cwd, '.vercel/output');
      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      const config = await fs.readJSON(join(output, 'config.json'));
      expect(config.framework).toEqual({
        slug: 'nextjs',
        version: '16.3.4',
      });
    } finally {
      delete process.env.NEXT_ENABLE_ADAPTER;
    }
  });

  it('should create symlinks for duplicate references to Lambda / EdgeFunction instances', async () => {
    if (process.platform === 'win32') {
      console.log('Skipping test on Windows');
      return;
    }
    const cwd = fixture('functions-symlink');
    const output = join(cwd, '.vercel/output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toEqual(0);

    // "functions" directory has output Functions
    const functions = await fs.readdir(join(output, 'functions'));
    expect(functions.sort()).toEqual([
      'edge.func',
      'edge2.func',
      'lambda.func',
      'lambda2.func',
    ]);
    expect(
      fs.lstatSync(join(output, 'functions/lambda.func')).isDirectory()
    ).toEqual(true);
    expect(
      fs.lstatSync(join(output, 'functions/edge.func')).isDirectory()
    ).toEqual(true);
    expect(
      fs.lstatSync(join(output, 'functions/lambda2.func')).isSymbolicLink()
    ).toEqual(true);
    expect(
      fs.lstatSync(join(output, 'functions/edge2.func')).isSymbolicLink()
    ).toEqual(true);
    expect(fs.readlinkSync(join(output, 'functions/lambda2.func'))).toEqual(
      'lambda.func'
    );
    expect(fs.readlinkSync(join(output, 'functions/edge2.func'))).toEqual(
      'edge.func'
    );
  });

  describe('with Vercel Speed Insights', () => {
    it('should not include VERCEL_ANALYTICS_ID if @vercel/speed-insights is present', async () => {
      const cwd = fixture('nextjs-with-speed-insights-package');
      const output = join(cwd, '.vercel/output');

      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      const env = await fs.readJSON(join(output, 'static', 'env.json'));
      expect(Object.keys(env).includes('VERCEL_ANALYTICS_ID')).toEqual(false);
    });

    it('should include VERCEL_ANALYTICS_ID if @vercel/speed-insights is not present', async () => {
      const cwd = fixture('nextjs-without-speed-insights-package');
      const output = join(cwd, '.vercel/output');

      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      const env = await fs.readJSON(join(output, 'static', 'env.json'));
      expect(Object.keys(env).includes('VERCEL_ANALYTICS_ID')).toEqual(true);
    });
  });

  describe('Next.js with root api', () => {
    it('should not add catch-all /api 404 so dynamic App Router routes work in production', async () => {
      const files = ['package.json', 'pages/index.js', 'api/legacy.js'];
      const pkg = {
        scripts: { build: 'next build' },
        devDependencies: { next: '13' },
      };
      const { rewriteRoutes } = await detectBuilders(files, pkg, {
        featHandleMiss: true,
        projectSettings: { framework: 'nextjs' },
      });
      const catchAllApi404 = rewriteRoutes?.find(
        (r: { src?: string; status?: number }) =>
          r.src === '^/api(/.*)?$' && r.status === 404
      );
      expect(catchAllApi404).toBeUndefined();
    });
  });

  describe('--standalone flag', () => {
    it('should convert FileFsRef to FileBlob when --standalone is used', async () => {
      const cwd = copyFixture('node');
      const output = join(cwd, '.vercel/output');
      client.cwd = cwd;
      client.setArgv('build', '--standalone');
      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      // Check that functions were created
      const functions = await fs.readdir(join(output, 'functions/api'));
      expect(functions.sort()).toEqual([
        'es6.func',
        'index.func',
        'mjs.func',
        'typescript.func',
      ]);

      // Check that vc-config.json files exist and don't have filePathMap after standalone processing
      for (const funcDir of functions) {
        const vcConfigPath = join(
          output,
          'functions/api',
          funcDir,
          '.vc-config.json'
        );
        const vcConfig = await fs.readJSON(vcConfigPath);

        // After standalone processing, filePathMap should be null (no file references)
        expect(vcConfig.filePathMap).toBeUndefined();

        // Check that the function files are present in the function directory
        const funcFiles = await fs.readdir(
          join(output, 'functions/api', funcDir)
        );
        expect(funcFiles).toContain('.vc-config.json');
        // The actual function files should be inlined as FileBlob, so we should see more than just the config
        expect(funcFiles.length).toBeGreaterThan(1);
      }
    });

    it('should work with static builds and --standalone flag', async () => {
      const cwd = copyFixture('static');
      const output = join(cwd, '.vercel/output');
      client.cwd = cwd;
      client.setArgv('build', '--standalone');
      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      // Static builds should work normally with standalone flag
      const builds = await fs.readJSON(join(output, 'builds.json'));
      expect(builds).toMatchObject({
        target: 'preview',
        builds: [
          {
            require: '@vercel/static',
            apiVersion: 2,
            src: '**',
            use: '@vercel/static',
          },
        ],
      });

      // "static" directory contains static files
      const files = await fs.readdir(join(output, 'static'));
      expect(files.sort()).toEqual(['index.html']);
    });
  });

  describe('deploymentId validation', () => {
    it('should allow deploymentId without dpl_ prefix in config.json', async () => {
      const cwd = copyFixture('static');

      // Create a build script that creates config.json with valid deploymentId
      // This simulates a builder using Build Output API that creates a valid config.json
      const buildScript = join(cwd, 'build.mjs');
      await fs.writeFile(
        buildScript,
        `import fs from 'fs';
import { join } from 'path';

const outputDir = join(process.cwd(), '.vercel', 'output');
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(
  join(outputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    deploymentId: 'my-deployment-123',
  }, null, 2)
);
`
      );

      // Create package.json with build script
      await fs.writeJSON(join(cwd, 'package.json'), {
        scripts: {
          build: 'node build.mjs',
        },
      });

      // Create vercel.json to use the build script
      await fs.writeJSON(join(cwd, 'vercel.json'), {
        builds: [
          {
            src: 'package.json',
            use: '@vercel/static-build',
          },
        ],
      });

      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toEqual(0);
    });

    it('should reject deploymentId with invalid characters (spaces) in config.json', async () => {
      const cwd = copyFixture('static');
      const output = join(cwd, '.vercel/output');

      const buildScript = join(cwd, 'build.mjs');
      await fs.writeFile(
        buildScript,
        `import fs from 'fs';
import { join } from 'path';

const outputDir = join(process.cwd(), '.vercel', 'output');
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(
  join(outputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    deploymentId: 'my deployment id',
  }, null, 2)
);
`
      );

      await fs.writeJSON(join(cwd, 'package.json'), {
        scripts: {
          build: 'node build.mjs',
        },
      });

      await fs.writeJSON(join(cwd, 'vercel.json'), {
        builds: [
          {
            src: 'package.json',
            use: '@vercel/static-build',
          },
        ],
      });

      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toEqual(1);

      await expect(client.stderr).toOutput(
        'contains invalid characters. Only alphanumeric characters'
      );

      const builds = await fs.readJSON(join(output, 'builds.json'));
      expect(builds.error).toMatchObject({
        code: 'INVALID_DEPLOYMENT_ID',
        message: expect.stringContaining('contains invalid characters'),
      });
    });

    it('should reject deploymentId with invalid characters (question mark) in config.json', async () => {
      const cwd = copyFixture('static');
      const output = join(cwd, '.vercel/output');

      const buildScript = join(cwd, 'build.mjs');
      await fs.writeFile(
        buildScript,
        `import fs from 'fs';
import { join } from 'path';

const outputDir = join(process.cwd(), '.vercel', 'output');
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(
  join(outputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    deploymentId: 'my-deployment?id=123',
  }, null, 2)
);
`
      );

      await fs.writeJSON(join(cwd, 'package.json'), {
        scripts: {
          build: 'node build.mjs',
        },
      });

      await fs.writeJSON(join(cwd, 'vercel.json'), {
        builds: [
          {
            src: 'package.json',
            use: '@vercel/static-build',
          },
        ],
      });

      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toEqual(1);

      const builds = await fs.readJSON(join(output, 'builds.json'));
      expect(builds.error).toMatchObject({
        code: 'INVALID_DEPLOYMENT_ID',
        message: expect.stringContaining('contains invalid characters'),
      });
    });

    it('should allow deploymentId with valid characters (base62 + hyphen + underscore) in config.json', async () => {
      const cwd = copyFixture('static');

      const buildScript = join(cwd, 'build.mjs');
      await fs.writeFile(
        buildScript,
        `import fs from 'fs';
import { join } from 'path';

const outputDir = join(process.cwd(), '.vercel', 'output');
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(
  join(outputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    deploymentId: 'my-deployment_v2-abc123XYZ',
  }, null, 2)
);
`
      );

      await fs.writeJSON(join(cwd, 'package.json'), {
        scripts: {
          build: 'node build.mjs',
        },
      });

      await fs.writeJSON(join(cwd, 'vercel.json'), {
        builds: [
          {
            src: 'package.json',
            use: '@vercel/static-build',
          },
        ],
      });

      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toEqual(0);
    });

    it('should reject deploymentId longer than 32 characters in config.json', async () => {
      const cwd = copyFixture('static');
      const output = join(cwd, '.vercel/output');

      // Create a build script that creates config.json with deploymentId > 32 chars
      const buildScript = join(cwd, 'build.mjs');
      await fs.writeFile(
        buildScript,
        `import fs from 'fs';
import { join } from 'path';

const outputDir = join(process.cwd(), '.vercel', 'output');
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(
  join(outputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    deploymentId: 'this-is-a-very-long-deployment-id-that-exceeds-32-chars',
  }, null, 2)
);
`
      );

      // Create package.json with build script
      await fs.writeJSON(join(cwd, 'package.json'), {
        scripts: {
          build: 'node build.mjs',
        },
      });

      // Create vercel.json to use the build script
      await fs.writeJSON(join(cwd, 'vercel.json'), {
        builds: [
          {
            src: 'package.json',
            use: '@vercel/static-build',
          },
        ],
      });

      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toEqual(1);

      await expect(client.stderr).toOutput(
        'must be 32 characters or less. Please choose a shorter deploymentId in your config'
      );

      const builds = await fs.readJSON(join(output, 'builds.json'));
      expect(builds.error).toMatchObject({
        code: 'INVALID_DEPLOYMENT_ID',
        message: expect.stringContaining('must be 32 characters or less'),
      });
    });

    it('should allow deploymentId with exactly 32 characters in config.json', async () => {
      const cwd = copyFixture('static');

      // Create a build script that creates config.json with exactly 32 character deploymentId
      const buildScript = join(cwd, 'build.mjs');
      await fs.writeFile(
        buildScript,
        `import fs from 'fs';
import { join } from 'path';

const outputDir = join(process.cwd(), '.vercel', 'output');
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(
  join(outputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    deploymentId: '12345678901234567890123456789012',
  }, null, 2)
);
`
      );

      // Create package.json with build script
      await fs.writeJSON(join(cwd, 'package.json'), {
        scripts: {
          build: 'node build.mjs',
        },
      });

      // Create vercel.json to use the build script
      await fs.writeJSON(join(cwd, 'vercel.json'), {
        builds: [
          {
            src: 'package.json',
            use: '@vercel/static-build',
          },
        ],
      });

      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toEqual(0);
    });
  });

  describe('non-interactive mode', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('outputs error JSON when project settings missing and --yes not set', async () => {
      const projectSettingsModule = await import(
        '../../src/util/projects/project-settings'
      );
      vi.spyOn(projectSettingsModule, 'readProjectSettings').mockResolvedValue(
        null
      );
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error('exit');
      }) as () => never);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const cwd = copyFixture('static');
      client.cwd = cwd;
      client.nonInteractive = true;
      client.setArgv('build');

      const exitCodePromise = build(client);

      await expect(exitCodePromise).resolves.toBe(1);
      expect(logSpy).toHaveBeenCalled();
      const payload = JSON.parse(
        logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
      );
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'project_settings_required',
        message: expect.stringMatching(/project settings|pull/),
        next: expect.any(Array),
      });
      expect(
        payload.next.some((n: { command: string }) =>
          n.command.includes('pull')
        )
      ).toBe(true);
    });

    it.each([
      ['--prod', 'production'],
      ['--environment=staging', 'staging'],
      ['--target=staging', 'staging'],
    ])('preserves project and %s in settings recovery commands', async (targetFlag, target) => {
      const cwd = await getWriteableDirectory();
      useUser();
      useTeams('team_dummy');
      vi.spyOn(linkModule, 'getLinkedProject').mockResolvedValue({
        status: 'linked',
        project: { ...defaultProject, name: 'existing-project' },
        org: { type: 'team', id: 'team_dummy', slug: 'team-dummy' },
      });
      client.cwd = cwd;
      client.nonInteractive = true;
      client.setArgv(
        'build',
        '--project=existing-project',
        targetFlag,
        '--scope=team-dummy'
      );
      vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(build(client)).resolves.toBe(1);

      const payload = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(payload.reason).toBe('project_settings_required');
      expect(payload.next[0].command).toContain('--project=existing-project');
      expect(payload.next[0].command).toContain(`--environment ${target}`);
      expect(payload.next[1].command).toContain('--project=existing-project');
      expect(payload.next[1].command).toContain(`--environment ${target}`);
      for (const next of payload.next) {
        expect(next.command).toContain('--scope=team-dummy');
      }
    });

    it('preserves project and target after a build failure', async () => {
      const dotenv = (await import('dotenv')).default;
      vi.spyOn(dotenv, 'config').mockImplementation(() => {
        throw new Error('build environment unavailable');
      });
      vi.spyOn(linkModule, 'getLinkedProject').mockResolvedValue({
        status: 'linked',
        project: { ...defaultProject, name: 'existing-project' },
        org: { type: 'team', id: 'team_dummy', slug: 'team-dummy' },
      });
      client.cwd = copyFixture('static');
      client.nonInteractive = true;
      client.setArgv(
        'build',
        '--project',
        'existing-project',
        '--prod',
        '--token',
        'test-secret'
      );

      expect(await build(client)).toBe(1);

      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.reason).toBe('build_failed');
      expect(
        payload.next.map((next: { command: string }) => next.command)
      ).toEqual([
        'vercel pull --yes --environment production --project existing-project',
        'vercel build --yes --environment production --project existing-project',
      ]);
      expect(JSON.stringify(payload.next)).not.toContain('test-secret');
    });

    it('outputs success JSON when build completes', async () => {
      const cwd = copyFixture('static');
      const outputDir = join(cwd, '.vercel/output');
      client.cwd = cwd;
      client.nonInteractive = true;
      client.setArgv('build');

      const exitCode = await build(client);
      expect(exitCode).toEqual(0);

      const stdout = client.stdout.getFullOutput();
      const payload = JSON.parse(stdout);
      expect(payload).toMatchObject({
        status: 'ok',
        outputDir,
        target: 'preview',
        message: expect.stringMatching(/completed/),
        next: expect.any(Array),
      });
      expect(
        payload.next.some((n: { command: string }) =>
          n.command.includes('deploy')
        )
      ).toBe(true);
    });
  });
});
