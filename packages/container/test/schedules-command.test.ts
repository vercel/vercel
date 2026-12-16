import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ContainerImage } from '@vercel/build-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createImagePublisher } from '../src/publish';
import {
  buildPrebuiltSchedulesCommandImage,
  buildSchedulesCommandImage,
} from '../src/schedules-command';
import type {
  BuildParams,
  BuildPushParams,
  ContainerEngine,
} from '../src/engines/types';
import type { BuildahClient } from '../src/clients/buildah';

it.each([
  [[]],
  [['COPY payload /payload']],
])('derives the dispatcher image unless ONBUILD triggers are pending (%j)', async triggers => {
  const params: BuildPushParams = {
    contextDir: '/project/jobs',
    dockerfilePath: '/project/jobs/Dockerfile.jobs',
    imageRef: 'vcr.vercel.com/team/project/schedule:deployment',
    repository: 'schedule',
    registry: 'vcr.vercel.com',
    username: 'user',
    token: 'token',
    buildArgs: { PROJECT_ARG: 'value' },
    buildTarget: 'jobs',
  };
  const localImage = 'localhost/schedule:local';
  const derived: string[] = [];
  const engine = {
    build: vi.fn(async (build: BuildPushParams) => {
      if (build !== params)
        derived.push(await readFile(build.dockerfilePath, 'utf8'));
      return localImage;
    }),
    onBuildTriggers: vi.fn(async () => triggers),
  };
  const result = buildSchedulesCommandImage(
    engine as unknown as ContainerEngine,
    params,
    __filename
  );
  if (triggers.length) {
    await expect(result).rejects.toThrow('declares ONBUILD');
    expect(engine.build).toHaveBeenCalledOnce();
    return;
  }
  await result;
  expect(engine.onBuildTriggers).toHaveBeenCalledExactlyOnceWith(localImage);
  expect(engine.build).toHaveBeenLastCalledWith(
    expect.objectContaining({
      imageRef: params.imageRef,
      buildArgs: undefined,
      buildTarget: undefined,
      baseImageIsLocal: true,
    })
  );
  expect(derived).toEqual([
    [
      `FROM ${localImage}`,
      'COPY --chmod=0555 schedules-command-dispatcher /__vercel_runtime/schedules-command-dispatcher',
      'ENTRYPOINT ["/__vercel_runtime/schedules-command-dispatcher"]',
    ].join('\n'),
  ]);
});

it('emits a private schedule function named after its service', async () => {
  const { build } = await import('../src');
  const result = await build({
    files: {},
    entrypoint: 'Dockerfile.jobs',
    workPath: '/project',
    repoRootPath: '/project',
    config: {
      command: ['must-not-bypass-dispatcher'],
      schedulesCommand: { command: ['python', 'a b', '', '$HOME'] },
    },
    service: { name: 'nightly' },
    meta: { isDev: true },
  });
  expect(result).toMatchObject({
    routes: [],
    output: {
      nightly: {
        runtime: 'container',
        environment: {
          VERCEL_SCHEDULE_RUN_COMMAND: '["python","a b","","$HOME"]',
        },
        experimentalTriggers: [{ type: 'schedule/v1beta' }],
      },
    },
  });
  if (!('output' in result) || !result.output || Array.isArray(result.output))
    throw new Error('Expected function output');
  expect(Object.keys(result.output)).toEqual(['nightly']);
  // The command travels in the environment, not as an override on the image.
  expect((result.output.nightly as ContainerImage).command).toBeUndefined();
  // The env var's earlier name, which this dispatcher no longer reads.
  expect(
    (result.output.nightly as { environment?: object }).environment
  ).not.toHaveProperty('VERCEL_SCHEDULE_COMMAND');
});

it.each([
  [[]],
  [['COPY payload /payload']],
])('derives the dispatcher image from a prebuilt base image unless ONBUILD triggers are pending (%j)', async triggers => {
  const baseImage = 'vcr.vercel.com/team/project/cli:v1';
  const pinnedImage = `vcr.vercel.com/team/project/cli@sha256:${'b'.repeat(64)}`;
  const derived: string[] = [];
  const calls: string[] = [];
  const engine = {
    pull: vi.fn(async (ref: string) => {
      calls.push(`pull:${ref}`);
      return pinnedImage;
    }),
    onBuildTriggers: vi.fn(async (ref: string) => {
      calls.push(`inspect:${ref}`);
      return triggers;
    }),
    build: vi.fn(async (build: BuildParams) => {
      calls.push(`build:${build.imageRef}`);
      derived.push(await readFile(build.dockerfilePath, 'utf8'));
      return build.imageRef;
    }),
  };
  const result = buildPrebuiltSchedulesCommandImage(
    engine as unknown as ContainerEngine,
    { imageRef: 'vcr.vercel.com/team/project/nightly:deployment' },
    baseImage,
    __filename
  );
  if (triggers.length) {
    await expect(result).rejects.toThrow(`"${baseImage}" declares ONBUILD`);
    expect(calls).toEqual([`pull:${baseImage}`, `inspect:${pinnedImage}`]);
    expect(engine.build).not.toHaveBeenCalled();
    return;
  }
  await result;
  expect(calls).toEqual([
    `pull:${baseImage}`,
    `inspect:${pinnedImage}`,
    'build:vcr.vercel.com/team/project/nightly:deployment',
  ]);
  expect(engine.build).toHaveBeenCalledWith(
    expect.objectContaining({
      imageRef: 'vcr.vercel.com/team/project/nightly:deployment',
      buildArgs: undefined,
      buildTarget: undefined,
      baseImageIsLocal: true,
    })
  );
  expect(derived).toEqual([
    [
      `FROM ${pinnedImage}`,
      'COPY --chmod=0555 schedules-command-dispatcher /__vercel_runtime/schedules-command-dispatcher',
      'ENTRYPOINT ["/__vercel_runtime/schedules-command-dispatcher"]',
    ].join('\n'),
  ]);
});

it('emits a private schedule function for a prebuilt image command schedule in dev', async () => {
  const { build } = await import('../src');
  const result = await build({
    files: {},
    entrypoint: '.vercel/images/nightly/<image>',
    workPath: '/project',
    repoRootPath: '/project',
    config: {
      handler: 'vcr.vercel.com/acme/shop/cli:v1',
      schedulesCommand: { command: ['python', 'task.py'] },
    },
    service: { name: 'nightly' },
    meta: { isDev: true },
  });
  expect(result).toMatchObject({
    routes: [],
    output: {
      nightly: {
        runtime: 'container',
        environment: {
          VERCEL_SCHEDULE_RUN_COMMAND: '["python","task.py"]',
        },
        experimentalTriggers: [{ type: 'schedule/v1beta' }],
      },
    },
  });
});

function fakeOidcToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      owner: 'acme',
      owner_id: 'team_acme',
      project: 'shop',
      project_id: 'prj_shop',
    })
  ).toString('base64url');
  return `hdr.${payload}.sig`;
}

afterEach(() => {
  delete process.env.VERCEL_OIDC_TOKEN;
  delete process.env.VERCEL_VCR_FORCE_LOGIN;
  delete process.env.VERCEL_BUILD_IMAGE;
  delete process.env.REGISTRY_AUTH_FILE;
  delete process.env.VERCEL_VCR_REGISTRY;
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('authenticates to VCR before pulling a prebuilt base image in OCI layout mode', async () => {
  process.env.VERCEL_OIDC_TOKEN = fakeOidcToken();
  process.env.VERCEL_VCR_FORCE_LOGIN = '1';

  const engine = {
    name: 'buildah',
    verifyLayoutExport: vi.fn(async () => {}),
    login: vi.fn(async () => {}),
  };
  const publisher = createImagePublisher({
    build: {
      baseImage: 'vcr.vercel.com/acme/shop/cli:v1',
      repository: 'schedule.nightly',
      tag: 'abc123',
      buildahClient: {} as BuildahClient,
      schedulesCommand: { command: ['python', 'task.py'] },
    },
    engine: engine as unknown as ContainerEngine,
    exportLayout: true,
  });
  const publication = await publisher.resolve();
  await publication.connect?.();

  expect(engine.verifyLayoutExport).toHaveBeenCalledOnce();
  expect(engine.login).toHaveBeenCalledExactlyOnceWith({
    registry: 'vcr.vercel.com',
    username: 'team_acme',
    token: process.env.VERCEL_OIDC_TOKEN,
  });
});

it('skips OCI layout pull login for a provisioned auth file only on Buildah, not Docker', async () => {
  const authDir = await mkdtemp(join(tmpdir(), 'vercel-auth-file-'));
  const authFile = join(authDir, 'auth.json');
  await writeFile(authFile, '{}');
  try {
    process.env.VERCEL_OIDC_TOKEN = fakeOidcToken();
    process.env.REGISTRY_AUTH_FILE = authFile;

    const dockerEngine = {
      name: 'docker',
      verifyLayoutExport: vi.fn(async () => {}),
      login: vi.fn(async () => {}),
    };
    const dockerPub = await createImagePublisher({
      build: {
        baseImage: 'vcr.vercel.com/acme/shop/cli:v1',
        repository: 'schedule.nightly',
        tag: 'abc123',
        buildahClient: {} as BuildahClient,
        schedulesCommand: { command: ['python', 'task.py'] },
      },
      engine: dockerEngine as unknown as ContainerEngine,
      exportLayout: true,
    }).resolve();
    await dockerPub.connect?.();
    expect(dockerEngine.login).toHaveBeenCalledExactlyOnceWith({
      registry: 'vcr.vercel.com',
      username: 'team_acme',
      token: process.env.VERCEL_OIDC_TOKEN,
    });

    const buildahEngine = {
      name: 'buildah',
      verifyLayoutExport: vi.fn(async () => {}),
      login: vi.fn(async () => {}),
    };
    const buildahPub = await createImagePublisher({
      build: {
        baseImage: 'vcr.vercel.com/acme/shop/cli:v1',
        repository: 'schedule.nightly',
        tag: 'abc123',
        buildahClient: {} as BuildahClient,
        schedulesCommand: { command: ['python', 'task.py'] },
      },
      engine: buildahEngine as unknown as ContainerEngine,
      exportLayout: true,
    }).resolve();
    await buildahPub.connect?.();
    expect(buildahEngine.login).not.toHaveBeenCalled();
  } finally {
    await rm(authDir, { recursive: true, force: true });
  }
});

it('authenticates separately to the base-image registry when VERCEL_VCR_REGISTRY points elsewhere', async () => {
  process.env.VERCEL_OIDC_TOKEN = fakeOidcToken();
  process.env.VERCEL_VCR_FORCE_LOGIN = '1';
  process.env.VERCEL_VCR_REGISTRY = 'staging.vcr.vercel.com';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 200 }))
  );

  vi.resetModules();
  const { createImagePublisher: createPublisher } = await import(
    '../src/publish'
  );

  const ociEngine = {
    name: 'docker',
    verifyLayoutExport: vi.fn(async () => {}),
    login: vi.fn(async () => {}),
  };
  const ociPub = await createPublisher({
    build: {
      baseImage: 'vcr.vercel.com/acme/shop/cli:v1',
      repository: 'schedule.nightly',
      tag: 'abc123',
      buildahClient: {} as BuildahClient,
      schedulesCommand: { command: ['python', 'task.py'] },
    },
    engine: ociEngine as unknown as ContainerEngine,
    exportLayout: true,
  }).resolve();
  await ociPub.connect?.();
  expect(ociEngine.login).toHaveBeenCalledExactlyOnceWith({
    registry: 'vcr.vercel.com',
    username: 'team_acme',
    token: process.env.VERCEL_OIDC_TOKEN,
  });

  const pushEngine = {
    name: 'docker',
    login: vi.fn(async () => {}),
  };
  const pushPub = await createPublisher({
    build: {
      baseImage: 'vcr.vercel.com/acme/shop/cli:v1',
      repository: 'schedule.nightly',
      tag: 'abc123',
      buildahClient: {} as BuildahClient,
      schedulesCommand: { command: ['python', 'task.py'] },
    },
    engine: pushEngine as unknown as ContainerEngine,
    exportLayout: false,
  }).resolve();
  await pushPub.connect?.();
  expect(pushEngine.login.mock.calls).toEqual([
    [
      {
        registry: 'staging.vcr.vercel.com',
        username: 'team_acme',
        token: process.env.VERCEL_OIDC_TOKEN,
      },
    ],
    [
      {
        registry: 'vcr.vercel.com',
        username: 'team_acme',
        token: process.env.VERCEL_OIDC_TOKEN,
      },
    ],
  ]);
});

it('rejects pushing a derived schedule image to the same repository as its prebuilt base image', async () => {
  process.env.VERCEL_OIDC_TOKEN = fakeOidcToken();
  const engine = { name: 'docker', login: vi.fn(async () => {}) };
  const publisher = createImagePublisher({
    build: {
      baseImage: 'vcr.vercel.com/acme/shop/schedule.nightly:v1',
      repository: 'schedule.nightly',
      tag: 'abc123',
      buildahClient: {} as BuildahClient,
      schedulesCommand: { command: ['python', 'task.py'] },
    },
    engine: engine as unknown as ContainerEngine,
    exportLayout: false,
  });
  await expect(publisher.resolve()).rejects.toThrow(
    'same repository as the prebuilt base image'
  );
});
