import { mkdir, mkdtemp, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { DaemonConfig } from '@vercel/build-utils';
import {
  getDaemonBuilders,
  splitDaemonEntrypoints,
  validateDaemonImageRepositories,
} from '../../src/get-daemon-builders';

let root: string;
let outside: string;
const scheduler: DaemonConfig = {
  root: 'backend',
  entrypoint: 'Dockerfile.vercel',
  command: ['python', '-m', 'scheduler'],
  instances: { sfo1: 1 },
};
const options = {
  daemons: { scheduler },
  files: ['backend/Dockerfile.vercel'],
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'daemon-build-'));
  outside = await mkdtemp(join(tmpdir(), 'daemon-build-outside-'));
  await writeFile(join(outside, 'Dockerfile'), 'FROM python:3.12-slim');
  await mkdir(join(root, 'backend'));
  await writeFile(
    join(root, 'backend/Dockerfile.vercel'),
    'FROM python:3.12-slim'
  );
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

it('creates a container build for each daemon', async () => {
  expect(await getDaemonBuilders({ workPath: root, ...options })).toEqual([
    {
      src: 'backend/Dockerfile.vercel',
      use: '@vercel/container',
      config: { daemon: { name: 'scheduler', ...scheduler } },
    },
  ]);
  expect(
    await getDaemonBuilders({ workPath: root, ...options, daemons: undefined })
  ).toEqual([]);
});

it('builds the stage named after `#` in the entrypoint', async () => {
  const daemons = splitDaemonEntrypoints({
    scheduler: { ...scheduler, entrypoint: 'Dockerfile.vercel#scheduler' },
  });
  expect(daemons).toEqual({
    scheduler: {
      ...scheduler,
      entrypoint: 'Dockerfile.vercel',
      buildTarget: 'scheduler',
    },
  });
  expect(
    await getDaemonBuilders({ ...options, workPath: root, daemons })
  ).toEqual([
    {
      src: 'backend/Dockerfile.vercel',
      use: '@vercel/container',
      config: {
        daemon: {
          name: 'scheduler',
          ...scheduler,
          entrypoint: 'Dockerfile.vercel',
          buildTarget: 'scheduler',
        },
      },
    },
  ]);
});

it('keeps daemons without a stage unchanged', () => {
  expect(splitDaemonEntrypoints({ scheduler })).toEqual({ scheduler });
  expect(splitDaemonEntrypoints(undefined)).toBeUndefined();
});

it('rejects daemons that share an image repository', () => {
  expect(() =>
    validateDaemonImageRepositories({ 'a--b': scheduler, 'a-b': scheduler })
  ).toThrow(
    expect.objectContaining({
      code: 'INVALID_DAEMONS',
      message:
        'Can\'t build daemon "a-b": daemon "a--b" uses the same image repository "daemon.a-b". Rename one of them.',
    })
  );
});

it('allows distinct image repositories', () => {
  expect(() =>
    validateDaemonImageRepositories({ worker: scheduler, a_b: scheduler })
  ).not.toThrow();
  expect(() => validateDaemonImageRepositories(undefined)).not.toThrow();
});

it('rejects Dockerfiles excluded from the project source', async () => {
  await expect(
    getDaemonBuilders({ workPath: root, ...options, files: [] })
  ).rejects.toMatchObject({ code: 'INVALID_DAEMON_ROOT' });
});

it('rejects Dockerfiles missing from disk', async () => {
  await expect(
    getDaemonBuilders({
      workPath: root,
      ...options,
      daemons: { scheduler: { ...scheduler, root: 'missing' } },
      files: ['missing/Dockerfile.vercel'],
    })
  ).rejects.toMatchObject({ code: 'INVALID_DAEMON_ROOT' });
});

it('rejects Dockerfiles that escape the project through symlinks', async () => {
  await symlink(outside, join(root, 'outside'));
  await expect(
    getDaemonBuilders({
      workPath: root,
      ...options,
      daemons: {
        daemon: { ...scheduler, root: 'outside', entrypoint: 'Dockerfile' },
      },
      files: ['outside/Dockerfile'],
    })
  ).rejects.toMatchObject({ code: 'INVALID_DAEMON_ROOT' });
});

it('builds Dockerfiles above the project inside the repository', async () => {
  const workPath = join(root, 'apps/web');
  await mkdir(workPath, { recursive: true });
  const daemon = { ...scheduler, root: '../../backend' };
  expect(
    await getDaemonBuilders({
      workPath,
      repoRootPath: root,
      daemons: { scheduler: daemon },
      files: [],
    })
  ).toEqual([
    {
      src: '../../backend/Dockerfile.vercel',
      use: '@vercel/container',
      config: { daemon: { name: 'scheduler', ...daemon } },
    },
  ]);
});

it('rejects Dockerfiles above the repository', async () => {
  await expect(
    getDaemonBuilders({
      workPath: root,
      daemons: {
        daemon: {
          ...scheduler,
          root: join('..', basename(outside)),
          entrypoint: 'Dockerfile',
        },
      },
      files: [],
    })
  ).rejects.toMatchObject({ code: 'INVALID_DAEMON_ROOT' });
  await symlink(outside, join(root, 'outside'));
  await mkdir(join(root, 'app'));
  await expect(
    getDaemonBuilders({
      workPath: join(root, 'app'),
      repoRootPath: root,
      daemons: {
        daemon: { ...scheduler, root: '../outside', entrypoint: 'Dockerfile' },
      },
      files: [],
    })
  ).rejects.toMatchObject({ code: 'INVALID_DAEMON_ROOT' });
});

// The root is the image's build context, so it's checked apart from the
// Dockerfile, which may sit outside it.
it('rejects a root outside the repository or that is not a directory', async () => {
  await writeFile(join(root, 'backend/Dockerfile'), 'FROM python:3.12-slim');
  const build = (daemonRoot: string, entrypoint: string) =>
    getDaemonBuilders({
      workPath: join(root, 'backend'),
      repoRootPath: root,
      daemons: { scheduler: { ...scheduler, root: daemonRoot, entrypoint } },
      files: ['Dockerfile'],
    });
  await expect(
    build('../..', `${basename(root)}/backend/Dockerfile`)
  ).rejects.toMatchObject({
    code: 'INVALID_DAEMON_ROOT',
    message:
      'Can\'t build daemon "scheduler": `root` "../.." is outside the repository.',
  });
  for (const daemonRoot of ['missing', 'Dockerfile.vercel']) {
    await expect(build(daemonRoot, '../Dockerfile')).rejects.toMatchObject({
      code: 'INVALID_DAEMON_ROOT',
      message: `Can't build daemon "scheduler": \`root\` "${daemonRoot}" isn't a directory.`,
    });
  }
});

const prebuilt: DaemonConfig = {
  image: 'vcr.vercel.com/acme/shop/worker:v1',
  command: ['./worker'],
  instances: { sfo1: 1 },
};

it('runs a prebuilt image without checking project files', async () => {
  expect(
    await getDaemonBuilders({
      workPath: root,
      daemons: { worker: prebuilt },
      files: [],
    })
  ).toEqual([
    {
      src: '.vercel/daemons/worker/<image>',
      use: '@vercel/container',
      config: {
        daemon: { name: 'worker', ...prebuilt },
        handler: 'vcr.vercel.com/acme/shop/worker:v1',
      },
    },
  ]);
});

it('runs :latest for a daemon image without a tag or digest', async () => {
  const [build] = await getDaemonBuilders({
    workPath: root,
    daemons: {
      worker: { ...prebuilt, image: 'vcr.vercel.com/acme/shop/worker' },
    },
    files: [],
  });
  expect(build.config).toMatchObject({
    daemon: { image: 'vcr.vercel.com/acme/shop/worker:latest' },
    handler: 'vcr.vercel.com/acme/shop/worker:latest',
  });
});

it('keeps a daemon image with a tag and a digest as written', async () => {
  const image = `vcr.vercel.com/acme/shop/worker:v1@sha256:${'a'.repeat(64)}`;
  const [build] = await getDaemonBuilders({
    workPath: root,
    daemons: { worker: { ...prebuilt, image } },
    files: [],
  });
  expect(build.config).toMatchObject({ daemon: { image }, handler: image });
});

it('passes the perimeter to built and prebuilt daemons', async () => {
  const perimeter = 'pmtr_0123456789abcdefghijklmnopqr';
  const builds = await getDaemonBuilders({
    workPath: root,
    daemons: {
      scheduler: { ...scheduler, perimeter },
      worker: { ...prebuilt, perimeter },
    },
    files: options.files,
  });
  expect(builds.map(build => build.config?.daemon?.perimeter)).toEqual([
    perimeter,
    perimeter,
  ]);
});

it('lets prebuilt images share a repository name', () => {
  expect(() =>
    validateDaemonImageRepositories({ 'a--b': prebuilt, 'a-b': scheduler })
  ).not.toThrow();
});

it('leaves prebuilt images out of entrypoint splitting', () => {
  expect(splitDaemonEntrypoints({ worker: prebuilt })).toEqual({
    worker: prebuilt,
  });
});
