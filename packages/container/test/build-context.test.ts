import { NowBuildError, type BuildOptions } from '@vercel/build-utils';
import { EventEmitter } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { build, startDevServer } from '../src';
import { resolveBuildContext } from '../src/build-context';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock('node:child_process', async importActual => ({
  ...(await importActual<typeof import('node:child_process')>()),
  spawn: spawnMock,
}));

let root: string;
let repo: string;
let service: string;
let outside: string;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'container-context-')));
  repo = join(root, 'repo');
  service = join(repo, 'service');
  // A shared prefix must not count as containment.
  outside = join(root, 'repo-outside');
  mkdirSync(service, { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(service, 'Dockerfile'), 'FROM scratch\n');
  writeFileSync(join(outside, 'Dockerfile'), 'FROM scratch\n');
  vi.stubEnv('VERCEL_CONTAINER_ENGINE', 'docker');
  spawnMock.mockReset();
  spawnMock.mockImplementation((command: string, args: string[]) => {
    if (command !== 'docker' || args[0] !== 'info') {
      throw new Error(`Unexpected command: ${command} ${args.join(' ')}`);
    }
    const child = new EventEmitter();
    Object.assign(child, {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    process.nextTick(() => child.emit('close', 0));
    return child;
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function context(
  contextDir = service,
  repoRootPath: string | undefined = repo
) {
  return {
    repoRootPath,
    workPath: contextDir,
    contextDir,
    dockerfilePath: join(contextDir, 'Dockerfile'),
  };
}

describe('container build context', () => {
  it('passes the canonical context and configured Dockerfile name to Docker in dev', async () => {
    const linked = join(repo, 'linked');
    symlinkSync(service, linked, 'junction');
    symlinkSync(
      join(service, 'Dockerfile'),
      join(service, 'Dockerfile.custom'),
      'file'
    );
    const defaultSpawn = spawnMock.getMockImplementation()!;
    spawnMock.mockImplementation((command: string, args: string[]) => {
      if (command === 'docker' && args[0] === 'build') {
        throw new Error('Stopped at Docker build boundary');
      }
      return defaultSpawn(command, args);
    });
    await expect(
      startDevServer({
        files: {},
        workPath: linked,
        repoRootPath: repo,
        entrypoint: 'Dockerfile.custom',
        config: {},
        service: { name: 'api' },
      })
    ).rejects.toThrow('Stopped at Docker build boundary');
    const [, args] = spawnMock.mock.calls.find(
      ([command, args]) => command === 'docker' && args[0] === 'build'
    )!;
    expect(args.slice(-3)).toEqual([
      '-f',
      join(linked, 'Dockerfile.custom'),
      service,
    ]);
  });

  it('allows a regular service directory', async () => {
    await expect(resolveBuildContext(context())).resolves.toBe(service);
  });

  it('allows the repository itself as context', async () => {
    await expect(
      resolveBuildContext({ ...context(), contextDir: repo })
    ).resolves.toBe(repo);
  });

  it('rejects a directory outside the repository with a shared name prefix', async () => {
    await expect(resolveBuildContext(context(outside))).rejects.toThrow(
      /context resolves outside the repository/
    );
  });

  it('returns the canonical context for an in-repository symlink', async () => {
    const linked = join(repo, 'linked');
    symlinkSync(service, linked, 'junction');
    await expect(resolveBuildContext(context(linked))).resolves.toBe(service);
  });

  it('allows a repository reached through a symlink', async () => {
    const linkedRepo = join(root, 'linked-repo');
    symlinkSync(repo, linkedRepo, 'junction');
    await expect(
      resolveBuildContext(context(join(linkedRepo, 'service'), linkedRepo))
    ).resolves.toBe(service);
  });

  it('allows a Dockerfile symlink whose target stays in the repository', async () => {
    const linked = join(service, 'Dockerfile.linked');
    symlinkSync(join(service, 'Dockerfile'), linked, 'file');
    await expect(
      resolveBuildContext({ ...context(), dockerfilePath: linked })
    ).resolves.toBe(service);
  });

  it('allows a monorepo job above the project but inside the repository', async () => {
    const project = join(repo, 'apps', 'web');
    mkdirSync(project, { recursive: true });
    await expect(
      resolveBuildContext(context(join(project, '..', '..', 'service')))
    ).resolves.toBe(service);
  });

  it('uses the work path as the boundary when no repository root is supplied', async () => {
    await expect(
      resolveBuildContext({ ...context(), repoRootPath: undefined })
    ).resolves.toBe(service);
    await expect(
      resolveBuildContext({
        ...context(),
        repoRootPath: undefined,
        contextDir: repo,
      })
    ).rejects.toThrow(/context resolves outside the repository/);
  });

  it('reports the filesystem error when the context does not exist', async () => {
    await expect(
      resolveBuildContext({ ...context(), contextDir: join(repo, 'missing') })
    ).rejects.toMatchObject({
      code: 'INVALID_CONTAINER_BUILD_CONTEXT',
      message: expect.stringContaining('(ENOENT)'),
    });
  });

  it('fails closed when the repository root does not exist', async () => {
    await expect(
      resolveBuildContext({ ...context(), repoRootPath: join(root, 'missing') })
    ).rejects.toMatchObject({ code: 'INVALID_CONTAINER_BUILD_CONTEXT' });
  });
});

describe.each([
  { name: 'build', run: build },
  { name: 'dev', run: startDevServer },
])('$name containment', ({ run }) => {
  function options(workPath: string, entrypoint = 'Dockerfile'): BuildOptions {
    return {
      files: {},
      workPath,
      repoRootPath: repo,
      entrypoint,
      config: {},
      service: { name: 'api', workspace: 'linked' },
    };
  }

  async function rejectsBeforeBuild(buildOptions: BuildOptions) {
    const result = run(buildOptions);
    await expect(result).rejects.toBeInstanceOf(NowBuildError);
    await expect(result).rejects.toMatchObject({
      code: 'INVALID_CONTAINER_BUILD_CONTEXT',
    });
    // The process boundary must never receive a build command or host context.
    expect(
      spawnMock.mock.calls.filter(([, args]) => args[0] !== 'info')
    ).toEqual([]);
  }

  it('rejects an external service-root symlink before starting an image build', async () => {
    const linked = join(repo, 'linked');
    symlinkSync(outside, linked, 'junction');
    await rejectsBeforeBuild(options(linked));
  });

  it('rejects an external symlink in an ancestor of the service root', async () => {
    mkdirSync(join(outside, 'nested'));
    writeFileSync(join(outside, 'nested', 'Dockerfile'), 'FROM scratch\n');
    const linked = join(repo, 'linked');
    symlinkSync(outside, linked, 'junction');
    await rejectsBeforeBuild(options(join(linked, 'nested')));
  });

  it('rejects an external Dockerfile symlink even with an internal context', async () => {
    symlinkSync(
      join(outside, 'Dockerfile'),
      join(service, 'Dockerfile.linked'),
      'file'
    );
    await rejectsBeforeBuild(options(service, 'Dockerfile.linked'));
  });

  it('rejects an external context for a legacy non-service Dockerfile build', async () => {
    const linked = join(repo, 'linked');
    symlinkSync(outside, linked, 'junction');
    await rejectsBeforeBuild({ ...options(linked), service: undefined });
  });

  it('rejects a legacy Dockerfile entrypoint that traverses outside the repository', async () => {
    await rejectsBeforeBuild({
      ...options(repo, '../repo-outside/Dockerfile'),
      service: undefined,
    });
  });

  it('rejects a missing Dockerfile with a structured path error', async () => {
    await rejectsBeforeBuild(options(service, 'Dockerfile.missing'));
  });

  it('rejects a dangling Dockerfile symlink with a structured path error', async () => {
    symlinkSync(
      join(outside, 'missing'),
      join(service, 'Dockerfile.dangling'),
      'file'
    );
    await rejectsBeforeBuild(options(service, 'Dockerfile.dangling'));
  });
});

it('rejects an external context in dev before probing an unavailable Docker daemon', async () => {
  spawnMock.mockImplementation(() => {
    throw new Error('Docker unavailable');
  });
  const linked = join(repo, 'linked');
  symlinkSync(outside, linked, 'junction');
  const result = startDevServer({
    files: {},
    workPath: linked,
    repoRootPath: repo,
    entrypoint: 'Dockerfile',
    config: {},
    service: { name: 'api', workspace: 'linked' },
  });
  await expect(result).rejects.toBeInstanceOf(NowBuildError);
  await expect(result).rejects.toMatchObject({
    code: 'INVALID_CONTAINER_BUILD_CONTEXT',
  });
  expect(spawnMock.mock.calls).toEqual([]);
});
