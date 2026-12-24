const fs = require('node:fs');
const path = require('node:path');
const {
  getChunkedTests,
  getScriptTestPatterns,
  intoChunks,
  intoStripedChunks,
  sortBySchedulePriority,
} = require('./chunk-tests');

describe('it should create chunks correctly', () => {
  it('should split chunks correctly less chunks than items', () => {
    const files = ['/first', '/second', '/third'];
    expect(intoChunks(1, 2, files)).toEqual([
      ['/first', '/second'],
      ['/third'],
    ]);
  });

  it('should split chunks correctly more chunks than items', () => {
    const files = ['/first', '/second', '/third'];
    expect(intoChunks(1, 5, files)).toEqual([
      ['/first'],
      ['/second'],
      ['/third'],
    ]);
  });

  it('should split chunks correctly equal chunks with items', () => {
    const files = ['/first', '/second', '/third'];
    expect(intoChunks(1, 3, files)).toEqual([
      ['/first'],
      ['/second'],
      ['/third'],
    ]);
  });

  it('stripes items round-robin across chunks to avoid alphabetical clustering', () => {
    const files = ['/a1', '/a2', '/b1', '/b2', '/c1'];
    expect(intoStripedChunks(2, files)).toEqual([
      ['/a1', '/b1', '/c1'],
      ['/a2', '/b2'],
    ]);
    expect(intoStripedChunks(5, ['/a', '/b'])).toEqual([['/a'], ['/b']]);
    expect(intoStripedChunks(3, [])).toEqual([]);
  });
});

describe('getScriptTestPatterns', () => {
  it('reads filters from the CLI test wrapper', () => {
    const packageJson = {
      scripts: {
        'test-unit': 'node scripts/test.mjs --run test/unit/',
      },
    };

    expect(getScriptTestPatterns(packageJson, 'test-unit')).toEqual([
      'test/unit/',
    ]);
  });

  it('reads filters from direct vitest commands', () => {
    const packageJson = {
      scripts: {
        'test-unit': 'vitest run --config ../../vitest.config.mts test/unit/',
      },
    };

    expect(getScriptTestPatterns(packageJson, 'test-unit')).toEqual([
      'test/unit/',
    ]);
  });

  it('keeps exact E2E files and ignores excluded files', () => {
    const packageJson = {
      scripts: {
        'test-e2e':
          'vitest run --config ../../vitest.config.mts test/test.js --exclude test/excluded.test.js',
      },
    };

    expect(getScriptTestPatterns(packageJson, 'test-e2e')).toEqual([
      'test/test.js',
    ]);
  });

  it('uses default patterns for an unfiltered vitest command', () => {
    const packageJson = {
      scripts: {
        'test-unit': 'vitest run --config ../../vitest.config.mts',
      },
    };

    expect(getScriptTestPatterns(packageJson, 'test-unit')).toContain(
      'test/**/*.test.ts'
    );
  });

  it('reads filters from a Turbo task command', () => {
    expect(
      getScriptTestPatterns(
        { scripts: {} },
        'test-e2e-artifacts',
        'vitest run test/artifact.test.ts'
      )
    ).toEqual(['test/artifact.test.ts']);
  });

  it('resolves a package script referenced by a Turbo task command', () => {
    expect(
      getScriptTestPatterns(
        {
          scripts: {
            'test-e2e': 'vitest run test/integration/',
          },
        },
        'test-e2e-builder',
        'pnpm run test-e2e'
      )
    ).toEqual(['test/integration/']);
  });

  it('reads filters from direct node vitest.mjs commands', () => {
    expect(
      getScriptTestPatterns(
        {
          scripts: {
            'test-e2e':
              'node node_modules/vitest/vitest.mjs run --config ../../vitest.e2e.config.mts test/integration-',
          },
        },
        'test-e2e-artifacts',
        'pnpm run test-e2e'
      )
    ).toEqual(['test/integration-*']);
  });
});

describe('getChunkedTests', () => {
  it('chunks the Node Builder E2E task', async () => {
    process.env.TURBO_TASKS = JSON.stringify([
      {
        package: '@vercel/node',
        directory: 'packages/node',
        task: 'test-e2e-builder',
        command: 'pnpm run test-e2e',
      },
    ]);

    try {
      const chunks = await getChunkedTests();

      expect(chunks).toHaveLength(7);
      expect(
        chunks.every(
          chunk =>
            chunk.scriptName === 'test-e2e-builder' &&
            chunk.testScript === 'test-e2e-builder'
        )
      ).toBe(true);
      expect(chunks.map(chunk => chunk.testPaths)).toEqual([
        ['--shard=1/7'],
        ['--shard=2/7'],
        ['--shard=3/7'],
        ['--shard=4/7'],
        ['--shard=5/7'],
        ['--shard=6/7'],
        ['--shard=7/7'],
      ]);
    } finally {
      delete process.env.TURBO_TASKS;
    }
  });

  it('shards examples and package artifact E2E tasks via Vitest shards', async () => {
    process.env.TURBO_TASKS = JSON.stringify([
      {
        package: 'examples',
        directory: 'examples',
        task: 'test-e2e-artifacts',
        command: 'pnpm run test-e2e',
      },
      {
        package: '@vercel/rust',
        directory: 'packages/rust',
        task: 'test-e2e-artifacts',
        command: 'pnpm run test-e2e',
      },
    ]);

    try {
      const chunks = await getChunkedTests();
      const exampleChunks = chunks.filter(c => c.packageName === 'examples');
      const rustChunks = chunks.filter(c => c.packageName === '@vercel/rust');

      expect(exampleChunks).toHaveLength(10);
      expect(
        exampleChunks.every(c => c.testScript === 'test-e2e-artifacts')
      ).toBe(true);
      expect(exampleChunks[0].testPaths).toEqual(['--shard=1/10']);

      expect(rustChunks).toHaveLength(2);
      expect(rustChunks.map(c => c.testPaths)).toEqual([
        ['--shard=1/2'],
        ['--shard=2/2'],
      ]);
    } finally {
      delete process.env.TURBO_TASKS;
    }
  });

  it('gives each CLI dev test file its own chunk', async () => {
    process.env.TURBO_TASKS = JSON.stringify([
      {
        package: '@vercel-internals/cli-core',
        directory: 'internals/cli-core',
        task: 'test-dev-artifacts',
        command: 'pnpm run test-dev',
      },
    ]);

    try {
      const chunks = await getChunkedTests();
      const devTestFiles = fs
        .readdirSync(path.join(__dirname, '../internals/cli-core/test/dev'))
        .filter(file => file.endsWith('.test.ts'));

      expect(devTestFiles.length).toBeGreaterThan(0);
      for (const runner of ['ubuntu-latest', 'macos-15']) {
        const runnerChunks = chunks.filter(chunk => chunk.runner === runner);
        expect(runnerChunks).toHaveLength(devTestFiles.length);
        expect(runnerChunks.every(chunk => chunk.testPaths.length === 1)).toBe(
          true
        );
      }
    } finally {
      delete process.env.TURBO_TASKS;
    }
  });

  it('invokes the build-utils E2E aggregate task in one runner cell', async () => {
    process.env.TURBO_TASKS = JSON.stringify([
      {
        package: '@vercel/build-utils',
        directory: 'packages/build-utils',
        task: 'test-e2e-artifacts',
        command: 'node -e process.exit(0)',
      },
    ]);

    try {
      const chunks = await getChunkedTests();

      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toMatchObject({
        packageName: '@vercel/build-utils',
        testScript: 'test-e2e-artifacts',
        testPaths: [],
      });
    } finally {
      delete process.env.TURBO_TASKS;
    }
  });

  it('schedules JavaScript, root, and native unit tasks', async () => {
    process.env.TURBO_TASKS = JSON.stringify([
      {
        package: '@vercel/backends',
        directory: 'packages/backends',
        task: 'test-unit',
      },
      { package: '//', directory: '', task: 'test' },
      {
        package: 'vercel_runtime',
        directory: 'crates/vercel_runtime',
        task: 'test',
      },
    ]);

    try {
      const chunks = await getChunkedTests();

      expect(
        chunks.some(
          chunk =>
            chunk.packageName === '@vercel/backends' &&
            chunk.scriptName === 'test-unit' &&
            chunk.testPaths.includes('test/unit.test.ts')
        )
      ).toBe(true);
      expect(chunks.some(chunk => chunk.packageName === '//')).toBe(true);
      expect(
        chunks
          .find(chunk => chunk.packageName === '//')
          .testPaths.includes('utils/chunk-tests.test.js')
      ).toBe(true);
      expect(
        chunks.some(
          chunk =>
            chunk.packageName === 'vercel_runtime' &&
            chunk.testPaths.length === 0
        )
      ).toBe(true);
    } finally {
      delete process.env.TURBO_TASKS;
    }
  });

  it('schedules the CLI build integration lane on the CLI unit matrix', async () => {
    process.env.TURBO_TASKS = JSON.stringify([
      {
        package: '@vercel-internals/cli-core',
        directory: 'internals/cli-core',
        task: 'test-build-integration',
        command: 'node scripts/test.mjs --run test/build-integration/',
      },
    ]);

    try {
      const chunks = await getChunkedTests();
      const buildIntegrationFiles = fs
        .readdirSync(
          path.join(__dirname, '../internals/cli-core/test/build-integration')
        )
        .filter(file => file.endsWith('.test.ts'))
        .map(file => `test/build-integration/${file}`)
        .sort();

      const windowsChunks = chunks.filter(
        chunk => chunk.runner === 'windows-latest'
      );
      const macChunks = chunks.filter(chunk => chunk.runner === 'macos-15');
      const otherChunks = chunks.filter(
        chunk =>
          chunk.runner !== 'windows-latest' && chunk.runner !== 'macos-15'
      );
      const windowsChunkCount = Math.min(4, buildIntegrationFiles.length);

      // Linux (node 22 and 24): one file per job.
      expect(otherChunks).toHaveLength(buildIntegrationFiles.length * 2);
      // macOS (node 24): every file in one job.
      expect(macChunks).toHaveLength(1);
      expect(macChunks[0].nodeVersion).toBe('24');
      expect([...macChunks[0].testPaths].sort()).toEqual(buildIntegrationFiles);
      // Windows (node 22 and 24): at most 4 jobs per Node version.
      expect(windowsChunks).toHaveLength(windowsChunkCount * 2);
      expect(
        chunks.every(
          chunk =>
            chunk.packageName === '@vercel-internals/cli-core' &&
            chunk.scriptName === 'test-build-integration' &&
            chunk.testScript === 'test'
        )
      ).toBe(true);
      expect(otherChunks.every(chunk => chunk.testPaths.length === 1)).toBe(
        true
      );
      expect(
        [...new Set(otherChunks.map(chunk => chunk.testPaths[0]))].sort()
      ).toEqual(buildIntegrationFiles);
      for (const nodeVersion of ['22', '24']) {
        const cells = windowsChunks.filter(
          chunk => chunk.nodeVersion === nodeVersion
        );
        expect(cells.map(chunk => chunk.allChunksLength)).toEqual(
          cells.map(() => windowsChunkCount)
        );
        expect(cells.flatMap(chunk => chunk.testPaths).sort()).toEqual(
          buildIntegrationFiles
        );
      }
      expect(
        [
          ...new Set(
            chunks.map(chunk => `${chunk.runner}/${chunk.nodeVersion}`)
          ),
        ].sort()
      ).toEqual([
        'macos-15/24',
        'ubuntu-latest/22',
        'ubuntu-latest/24',
        'windows-latest/22',
        'windows-latest/24',
      ]);
    } finally {
      delete process.env.TURBO_TASKS;
    }
  });
});

describe('sortBySchedulePriority', () => {
  const cells = [
    {
      packageName: '@vercel/node',
      scriptName: 'test-unit',
      runner: 'ubuntu-latest',
      label: 'node',
    },
    {
      packageName: '@vercel-internals/cli-core',
      scriptName: 'test-e2e',
      runner: 'ubuntu-latest',
      label: 'cli-e2e',
    },
    {
      packageName: '@vercel-internals/cli-core',
      scriptName: 'test-unit',
      runner: 'ubuntu-latest',
      label: 'cli-linux',
    },
    {
      packageName: '@vercel/next',
      scriptName: 'test-unit',
      runner: 'windows-latest',
      label: 'next-windows',
    },
    {
      packageName: '@vercel-internals/cli-core',
      scriptName: 'test-unit',
      runner: 'windows-latest',
      label: 'cli-windows',
    },
  ];

  it('uses coarse task and runner priorities while preserving stable ties', () => {
    expect(sortBySchedulePriority(cells).map(cell => cell.label)).toEqual([
      'cli-windows',
      'cli-linux',
      'next-windows',
      'node',
      'cli-e2e',
    ]);
  });
});
