import { join } from 'node:path';
import fs from 'fs-extra';
import { describe, expect, it } from 'vitest';
import { getWriteableDirectory } from '@vercel/build-utils';
import {
  planUvWorkspaceBuilds,
  type UvWorkspaceCandidate,
} from '../../src/uv-workspace-builds';

/** A uv workspace with Python services in `services/api` and `services/web`. */
async function createWorkspace({
  lockfile = false,
  files = {},
}: {
  lockfile?: boolean;
  files?: Record<string, string>;
} = {}): Promise<string> {
  const root = await getWriteableDirectory();
  const allFiles: Record<string, string> = {
    'pyproject.toml': '[tool.uv.workspace]\nmembers = ["services/*"]\n',
    'services/api/pyproject.toml': '[project]\nname = "api"\n',
    'services/api/main.py': '',
    'services/web/pyproject.toml': '[project]\nname = "web"\n',
    'services/web/main.py': '',
    ...(lockfile
      ? {
          'uv.lock': [
            'version = 1',
            '',
            '[[package]]',
            'name = "api"',
            'version = "0.0.0"',
            'source = { virtual = "services/api" }',
            '',
            '[[package]]',
            'name = "web"',
            'version = "0.0.0"',
            'source = { virtual = "services/web" }',
            '',
          ].join('\n'),
        }
      : {}),
    ...files,
  };
  for (const [path, content] of Object.entries(allFiles)) {
    await fs.outputFile(join(root, path), content);
  }
  return root;
}

function service(
  root: string,
  name: string,
  overrides: Partial<UvWorkspaceCandidate<string>> = {}
): UvWorkspaceCandidate<string> {
  return {
    build: name,
    builderUse: '@vercel/python',
    serviceDir: join(root, 'services', name),
    entrypointDir: join(root, 'services', name),
    defaultInstall: true,
    ...overrides,
  };
}

async function plan(root: string, candidates: UvWorkspaceCandidate<string>[]) {
  const { independent, lockedByFirst } = await planUvWorkspaceBuilds({
    candidates,
    repoRootPath: root,
  });
  return {
    independent: [...independent].sort(),
    lockedByFirst: [...lockedByFirst].sort(),
  };
}

describe('planUvWorkspaceBuilds()', () => {
  it('lets every service build independently when the workspace lockfile is committed', async () => {
    const root = await createWorkspace({ lockfile: true });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual({ independent: ['api', 'web'], lockedByFirst: [] });
  });

  it('has the first service lock the workspace when there is no lockfile yet', async () => {
    const root = await createWorkspace();

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual({ independent: [], lockedByFirst: ['api', 'web'] });
  });

  it('recognizes a uv workspace declared with an inline table', async () => {
    const root = await createWorkspace({
      lockfile: true,
      files: {
        'pyproject.toml':
          '[tool.uv]\nworkspace = { members = ["services/*"] }\n',
      },
    });

    expect(
      (await plan(root, [service(root, 'api'), service(root, 'web')]))
        .independent
    ).toEqual(['api', 'web']);
  });

  const keepsBuildsInOrder = { independent: [], lockedByFirst: [] };

  it('keeps builds in order when a service runs its own install command', async () => {
    const root = await createWorkspace({ lockfile: true });

    expect(
      await plan(root, [
        service(root, 'api'),
        service(root, 'web', { defaultInstall: false }),
      ])
    ).toEqual(keepsBuildsInOrder);
  });

  it.each([
    'vercel-install',
    'now-install',
    'install',
  ])('keeps builds in order when a service has a "%s" script', async script => {
    const root = await createWorkspace({
      lockfile: true,
      files: {
        'services/web/pyproject.toml': `[project]\nname = "web"\n\n[tool.vercel.scripts]\n${script} = "pip install ."\n`,
      },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  it('keeps builds in order when a service installs from requirements.txt', async () => {
    const root = await createWorkspace({ lockfile: true });
    await fs.remove(join(root, 'services/web/pyproject.toml'));
    await fs.outputFile(join(root, 'services/web/requirements.txt'), 'idna\n');

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  it('keeps builds in order when an entrypoint has a manifest of its own below the service', async () => {
    const root = await createWorkspace({
      lockfile: true,
      files: { 'services/web/app/requirements.txt': 'idna\n' },
    });

    expect(
      await plan(root, [
        service(root, 'api'),
        service(root, 'web', {
          entrypointDir: join(root, 'services/web/app'),
        }),
      ])
    ).toEqual(keepsBuildsInOrder);
  });

  it('keeps builds in order when two services share a directory', async () => {
    const root = await createWorkspace({ lockfile: true });

    expect(
      await plan(root, [
        service(root, 'api'),
        service(root, 'api', { build: 'api-worker' }),
      ])
    ).toEqual(keepsBuildsInOrder);
  });

  it('keeps builds in order when the workspace root is one of the services', async () => {
    const root = await createWorkspace({
      lockfile: true,
      files: {
        'pyproject.toml':
          '[project]\nname = "root"\n\n[tool.uv.workspace]\nmembers = ["services/*"]\n',
      },
    });

    expect(
      await plan(root, [
        service(root, 'api'),
        service(root, 'root', { serviceDir: root, entrypointDir: root }),
      ])
    ).toEqual(keepsBuildsInOrder);
  });

  it.each([
    [
      'a service uses another workspace member',
      'services/web/pyproject.toml',
      '[project]\nname = "web"\ndependencies = ["shared"]\n\n[tool.uv.sources]\nshared = { workspace = true }\n',
    ],
    [
      'a service uses a package from a local path',
      'services/web/pyproject.toml',
      '[project]\nname = "web"\ndependencies = ["shared"]\n\n[tool.uv.sources]\nshared = { path = "../../libs/shared" }\n',
    ],
    [
      'the workspace root declares a workspace source for every member',
      'pyproject.toml',
      '[tool.uv.workspace]\nmembers = ["services/*"]\n\n[tool.uv.sources]\nshared = { workspace = true }\n',
    ],
  ])('keeps builds in order when %s, since builds would build it in the same place', async (_case, path, content) => {
    const root = await createWorkspace({
      lockfile: true,
      files: { [path]: content },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  it.each([
    [
      'excluded by the workspace',
      '[tool.uv.workspace]\nmembers = ["services/*"]\nexclude = ["services/api"]\n',
    ],
    [
      'not listed as a member',
      '[tool.uv.workspace]\nmembers = ["services/web"]\n',
    ],
  ])('keeps builds in order when a service is %s', async (_case, pyproject) => {
    const root = await createWorkspace({
      files: { 'pyproject.toml': pyproject },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  it.each([
    'dependencies = ["shared @ file:///opt/libs/shared"]',
    'dependencies = ["shared @ ../../libs/shared"]',
    'optional-dependencies = { extra = ["shared @ file:///opt/libs/shared"] }',
  ])('keeps builds in order when a service references a local package directly (%s)', async requirement => {
    const root = await createWorkspace({
      files: {
        'services/web/pyproject.toml': `[project]\nname = "web"\n${requirement}\n`,
      },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  it.each([
    ['dependencies', keepsBuildsInOrder],
    ['optional-dependencies', keepsBuildsInOrder],
    ['version', { independent: [], lockedByFirst: ['api', 'web'] }],
  ])('without a lockfile, a service whose build backend supplies its %s plans %j', async (field, expected) => {
    // Dependencies from a build backend (e.g. read from a requirements file)
    // may include a shared local package the manifest doesn't show.
    const root = await createWorkspace({
      files: {
        'services/web/pyproject.toml': `[project]\nname = "web"\ndynamic = ["${field}"]\n`,
      },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(expected);
  });

  it('keeps builds in order without a lockfile when the workspace root has backend-supplied dependencies', async () => {
    const root = await createWorkspace({
      files: {
        'pyproject.toml':
          '[project]\nname = "root"\ndynamic = ["dependencies"]\n\n[tool.uv.workspace]\nmembers = ["services/*"]\n',
      },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  const independently = { independent: ['api', 'web'], lockedByFirst: [] };

  it.each([
    ['no build system (a virtual project)', '', independently],
    [
      'uv_build',
      '[build-system]\nrequires = ["uv_build"]\nbuild-backend = "uv_build"\n',
      independently,
    ],
    [
      'flit_core',
      '[build-system]\nrequires = ["flit_core"]\nbuild-backend = "flit_core.buildapi"\n',
      independently,
    ],
    [
      'hatchling',
      '[build-system]\nrequires = ["hatchling"]\nbuild-backend = "hatchling.build"\n',
      independently,
    ],
    [
      'hatchling with a build hook',
      '[build-system]\nrequires = ["hatchling"]\nbuild-backend = "hatchling.build"\n\n[tool.hatch.build.hooks.custom]\n',
      keepsBuildsInOrder,
    ],
    [
      'hatchling with build dependencies',
      '[build-system]\nrequires = ["hatchling"]\nbuild-backend = "hatchling.build"\n\n[tool.hatch.build]\ndependencies = ["shared @ {root:uri}/../../libs/shared"]\n',
      keepsBuildsInOrder,
    ],
    [
      'hatchling with wheel build dependencies',
      '[build-system]\nrequires = ["hatchling"]\nbuild-backend = "hatchling.build"\n\n[tool.hatch.build.targets.wheel]\ndependencies = ["cython"]\n',
      keepsBuildsInOrder,
    ],
    [
      'hatchling with a metadata hook',
      '[build-system]\nrequires = ["hatchling"]\nbuild-backend = "hatchling.build"\n\n[tool.hatch.metadata.hooks.custom]\n',
      keepsBuildsInOrder,
    ],
    [
      'hatchling with environment dependencies',
      '[build-system]\nrequires = ["hatchling"]\nbuild-backend = "hatchling.build"\n\n[tool.hatch.envs.test]\ndependencies = ["pytest"]\n',
      independently,
    ],
    [
      'an in-tree backend named like an allowed one',
      '[build-system]\nrequires = []\nbuild-backend = "uv_build"\nbackend-path = ["_build"]\n',
      keepsBuildsInOrder,
    ],
    [
      'setuptools',
      '[build-system]\nrequires = ["setuptools"]\nbuild-backend = "setuptools.build_meta"\n',
      keepsBuildsInOrder,
    ],
    [
      'poetry-core',
      '[build-system]\nrequires = ["poetry-core"]\nbuild-backend = "poetry.core.masonry.api"\n',
      keepsBuildsInOrder,
    ],
    [
      'setuptools, but uv does not build it',
      '[build-system]\nrequires = ["setuptools"]\nbuild-backend = "setuptools.build_meta"\n\n[tool.uv]\npackage = false\n',
      independently,
    ],
    [
      'no build system, but uv builds it anyway',
      '[tool.uv]\npackage = true\n',
      keepsBuildsInOrder,
    ],
  ])('plans builds for a service project built by %s', async (_backend, buildConfig, expected) => {
    // A build backend may request more build requirements while uv builds
    // the service, which could be a local package built in its source dir.
    const root = await createWorkspace({
      lockfile: true,
      files: {
        'services/web/pyproject.toml': `[project]\nname = "web"\n\n${buildConfig}`,
      },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(expected);
  });

  it('keeps builds in order without a lockfile when a Hatch service has build dependencies', async () => {
    const root = await createWorkspace({
      files: {
        'services/web/pyproject.toml':
          '[project]\nname = "web"\n\n[build-system]\nrequires = ["hatchling"]\nbuild-backend = "hatchling.build"\n\n[tool.hatch.build]\ndependencies = ["shared @ {root:uri}/../../libs/shared"]\n',
      },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  it('keeps builds in order when a Hatch service has a hatch_build.py hook', async () => {
    const root = await createWorkspace({
      lockfile: true,
      files: {
        'services/web/pyproject.toml':
          '[project]\nname = "web"\n\n[build-system]\nrequires = ["hatchling"]\nbuild-backend = "hatchling.build"\n',
        'services/web/hatch_build.py': '',
      },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  it('recognizes services the lockfile lists by absolute path, and still spots an absolute shared package', async () => {
    const root = await createWorkspace({ lockfile: true });
    const lock = (extra: string[]) =>
      [
        'version = 1',
        '',
        '[[package]]',
        'name = "api"',
        'version = "0.0.0"',
        `source = { editable = ${JSON.stringify(join(root, 'services/api'))} }`,
        '',
        '[[package]]',
        'name = "web"',
        'version = "0.0.0"',
        'source = { virtual = "services/web" }',
        ...extra,
        '',
      ].join('\n');

    await fs.outputFile(join(root, 'uv.lock'), lock([]));
    const withoutShared = await plan(root, [
      service(root, 'api'),
      service(root, 'web'),
    ]);
    await fs.outputFile(
      join(root, 'uv.lock'),
      lock([
        'dependencies = [{ name = "shared" }]',
        '',
        '[[package]]',
        'name = "shared"',
        'version = "0.0.0"',
        `source = { directory = ${JSON.stringify(join(root, '../shared'))} }`,
      ])
    );
    const withShared = await plan(root, [
      service(root, 'api'),
      service(root, 'web'),
    ]);

    expect({ withoutShared, withShared }).toEqual({
      withoutShared: independently,
      withShared: keepsBuildsInOrder,
    });
  });

  it('lets services with backend-supplied dependencies build independently when the lockfile shows no shared local package', async () => {
    const root = await createWorkspace({
      lockfile: true,
      files: {
        'services/web/pyproject.toml':
          '[project]\nname = "web"\ndynamic = ["dependencies"]\n',
      },
    });

    expect(
      (await plan(root, [service(root, 'api'), service(root, 'web')]))
        .independent
    ).toEqual(['api', 'web']);
  });

  it.each([
    ['uv run --with-requirements extra.txt build.py', keepsBuildsInOrder],
    ['uv sync && python build.py', keepsBuildsInOrder],
    ['UV.EXE sync', keepsBuildsInOrder],
    ['python build.py --uvicorn', independently],
  ])('with the build command "%s", plans %j', async (buildCommand, expected) => {
    // uv can lock or sync the workspace while another build reads it.
    const root = await createWorkspace({ lockfile: true });

    expect(
      await plan(root, [
        service(root, 'api'),
        service(root, 'web', { buildCommand }),
      ])
    ).toEqual(expected);
  });

  it('keeps builds in order when a service build script runs uv', async () => {
    const root = await createWorkspace({
      lockfile: true,
      files: {
        'services/web/pyproject.toml':
          '[project]\nname = "web"\n\n[tool.vercel.scripts]\nbuild = "uv run manage.py collectstatic"\n',
      },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  it.each([
    [
      'a file URL source',
      '[tool.uv.sources]\nshared = { url = "file:///opt/libs/shared-0.1.0.tar.gz" }\n',
    ],
    [
      'an extra build dependency on a local package',
      '[tool.uv.extra-build-dependencies]\nnative = ["shared @ file:///opt/libs/shared"]\n',
    ],
  ])('keeps builds in order when a service declares %s', async (_case, extra) => {
    const root = await createWorkspace({
      files: {
        'services/web/pyproject.toml': `[project]\nname = "web"\ndependencies = ["shared", "native"]\n\n${extra}`,
      },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  it('keeps builds in order when the lockfile resolves a shared local package', async () => {
    const root = await createWorkspace({ lockfile: true });
    await fs.appendFile(
      join(root, 'uv.lock'),
      [
        '[[package]]',
        'name = "shared"',
        'version = "0.0.0"',
        'source = { directory = "../libs/shared" }',
        '',
        '[[package]]',
        'name = "registry-lib"',
        'version = "1.0.0"',
        'source = { registry = "https://pypi.org/simple" }',
        'dependencies = [{ name = "shared" }]',
        '',
      ].join('\n')
    );

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  it('keeps builds in order when the lockfile shows a service depending on another', async () => {
    const root = await createWorkspace({
      lockfile: true,
      files: {
        'uv.lock': [
          'version = 1',
          '',
          '[[package]]',
          'name = "api"',
          'version = "0.0.0"',
          'source = { editable = "services/api" }',
          '',
          '[[package]]',
          'name = "web"',
          'version = "0.0.0"',
          'source = { virtual = "services/web" }',
          'dependencies = [{ name = "api" }]',
          '',
        ].join('\n'),
      },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  it('keeps builds in order when the lockfile cannot be read', async () => {
    const root = await createWorkspace({
      lockfile: true,
      files: { 'uv.lock': '[[package]\nbroken' },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });

  it('lets services build independently when the lockfile has an unused local root project', async () => {
    const root = await createWorkspace({ lockfile: true });
    await fs.appendFile(
      join(root, 'uv.lock'),
      '[[package]]\nname = "root"\nversion = "0.0.0"\nsource = { editable = "." }\n'
    );

    expect(
      (await plan(root, [service(root, 'api'), service(root, 'web')]))
        .independent
    ).toEqual(['api', 'web']);
  });

  it('leaves a lone service of a workspace alone', async () => {
    const root = await createWorkspace({ lockfile: true });

    expect(await plan(root, [service(root, 'api')])).toEqual(
      keepsBuildsInOrder
    );
  });

  it('leaves services that are not in a uv workspace alone', async () => {
    const root = await createWorkspace({
      lockfile: true,
      files: { 'pyproject.toml': '[project]\nname = "root"\n' },
    });

    expect(
      await plan(root, [service(root, 'api'), service(root, 'web')])
    ).toEqual(keepsBuildsInOrder);
  });
});
