import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizePath, type Lambda } from '@vercel/build-utils';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { readFunctions } from '../../../../internals/cli-core/src/util/describe/vendor/build-container/container/src/utils/build-output-api/functions/read-functions';
import { groupBundleableLambdas } from '../../../../internals/cli-core/src/util/describe/vendor/build-container/container/src/utils/build-output-api/group-lambdas';
import {
  adapterPath,
  buildGoRouteServer,
  loadAdapter,
  makeAdapterContext,
  packagerPath,
  stubShippedContainer,
  unloadAdapter,
} from './go-adapter-fixture';

const { groupLambdas } = vi.hoisted(() => ({ groupLambdas: vi.fn() }));
vi.mock(
  '../../../../internals/cli-core/src/util/describe/vendor/packages/group-lambdas/src/group-lambdas',
  () => ({ groupLambdas })
);

const imageRef = `vcr.vercel.com/team/project/next-go@sha256:${'a'.repeat(64)}`;
const layoutDigest = `sha256:${'b'.repeat(64)}`;

describe('Go adapter producer-contract integration', () => {
  let work: string;
  let userServerPath: string;
  let projectDir: string | undefined;
  let restoreContainer: () => void;
  const createBuilder = vi.fn();
  const buildImage = vi.fn();
  const closeBuilder = vi.fn();

  beforeAll(async () => {
    // Test the adapter and Go packager that @vercel/next actually ships. Run
    // `pnpm --filter @vercel/next build` first.
    await Promise.all([access(adapterPath), access(packagerPath)]);
    work = await mkdtemp(join(tmpdir(), 'next-go-contract-'));
    userServerPath = await buildGoRouteServer(work);
    restoreContainer = stubShippedContainer({
      ExecutableImageBuilder: { create: createBuilder },
    });
  });

  beforeEach(() => {
    closeBuilder.mockReset().mockResolvedValue(undefined);
    buildImage
      .mockReset()
      .mockResolvedValue({ kind: 'registry', reference: imageRef });
    createBuilder
      .mockReset()
      .mockResolvedValue({ build: buildImage, close: closeBuilder });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    groupLambdas.mockReset();
    if (projectDir) await rm(projectDir, { recursive: true, force: true });
    projectDir = undefined;
    unloadAdapter();
  });

  afterAll(async () => {
    restoreContainer?.();
    if (work) await rm(work, { recursive: true, force: true });
  });

  async function makeContext(
    includeGo = true,
    includeNode = true,
    includeGoAssets = false,
    includeGoMiddleware = false
  ) {
    const context = await makeAdapterContext({
      work,
      userServerPath,
      includeGo,
      includeNode,
      includeGoAssets,
      includeGoMiddleware,
    });
    projectDir = context.projectDir;
    return context;
  }

  // Node filePathMap hydration currently requires POSIX adapter paths.
  // Exercise Go packaging and deserialization on every host independently.
  it.each(
    process.platform === 'win32' ? [false] : [false, true]
  )('ships Go routes as container functions and preserves grouping eligibility (Node outputs=%s)', async includeNode => {
    const context = await makeContext(true, includeNode);
    await loadAdapter().onBuildComplete(context);
    const outputDir = join(context.distDir, 'output');
    const functionsDir = join(outputDir, 'functions');

    // Both fixture routes are the same executable, so they share one image.
    expect(createBuilder).toHaveBeenCalledTimes(1);
    expect(createBuilder).toHaveBeenCalledWith(
      expect.objectContaining({ repository: 'next-go' })
    );
    expect(buildImage).toHaveBeenCalledTimes(1);
    expect(closeBuilder).toHaveBeenCalledTimes(1);

    for (const name of ['go-a', 'go-b']) {
      const functionDir = join(functionsDir, `api/${name}.func`);
      const config = JSON.parse(
        await readFile(join(functionDir, '.vc-config.json'), 'utf8')
      );
      expect(config).toMatchObject({
        runtime: 'container',
        handler: imageRef,
        runtimeLanguage: 'go',
        architecture: 'x86_64',
        operationType: 'API',
        maxDuration: name === 'go-a' ? 17 : 19,
        framework: { slug: 'nextjs', version: '16.3.0-canary.96' },
      });
      expect(config).not.toHaveProperty('image');
      expect(config.environment).toBeUndefined();
      if (name === 'go-a') expect(config.regions).toEqual(['sfo1']);
      expect(config.launcherType).toBeUndefined();
      expect(config.supportsMultiPayloads).toBeUndefined();
      expect(config.experimentalAllowBundling).not.toBe(true);
      // The image holds the executable; the function carries no files.
      expect(await readdir(functionDir)).toEqual(['.vc-config.json']);
    }

    const functions = await readFunctions({
      outputDir,
      repoRootPath: context.repoRoot,
    });
    // The build-container reader indexes functions by native filesystem paths.
    const nodeAPath = join('api', 'node-a');
    const nodeBPath = join('api', 'node-b');
    let groupedKeys: string[] = [];
    groupLambdas.mockImplementation(async (lambdas: Record<string, Lambda>) => {
      groupedKeys = Object.keys(lambdas).map(normalizePath).sort();
      // The real orchestration selects bundleable outputs and replaces their
      // identities; this stub leaves the production grouping algorithm outside
      // this consumer-contract test.
      const sharedNodeFunction = lambdas[nodeAPath];
      return {
        [nodeAPath]: sharedNodeFunction,
        [nodeBPath]: sharedNodeFunction,
      };
    });
    await groupBundleableLambdas({ functions, options: {} });
    if (includeNode) {
      expect(groupedKeys).toEqual(['api/node-a', 'api/node-b']);
      expect(functions.lambdas.get(nodeAPath)).toBe(
        functions.lambdas.get(nodeBPath)
      );
    } else {
      expect(groupLambdas).not.toHaveBeenCalled();
    }
    const goA = functions.lambdas.get(join('api', 'go-a'))!;
    const goB = functions.lambdas.get(join('api', 'go-b'))!;
    expect(goA).not.toBe(goB);
    for (const output of [goA, goB]) {
      expect(output).toMatchObject({
        type: 'Lambda',
        runtime: 'container',
        handler: imageRef,
        runtimeLanguage: 'go',
        files: {},
      });
      expect(output.environment).toEqual({});
    }
  });

  it('copies one OCI layout into each Go function in layout mode', async () => {
    buildImage.mockImplementation(async ({ layoutDir }) => {
      await mkdir(join(layoutDir, 'blobs'), { recursive: true });
      return {
        kind: 'oci-layout',
        directory: layoutDir,
        manifestDigest: layoutDigest,
      };
    });
    const context = await makeContext(true, false);
    await loadAdapter().onBuildComplete(context);

    expect(buildImage).toHaveBeenCalledTimes(1);
    const [{ layoutDir }] = buildImage.mock.calls[0];
    for (const name of ['go-a', 'go-b']) {
      const functionDir = join(
        context.distDir,
        `output/functions/api/${name}.func`
      );
      expect(
        JSON.parse(await readFile(join(functionDir, '.vc-config.json'), 'utf8'))
      ).toMatchObject({
        runtime: 'container',
        handler: layoutDigest,
        image: { type: 'oci-layout', path: 'image' },
      });
      expect((await readdir(functionDir)).sort()).toEqual([
        '.vc-config.json',
        'image',
      ]);
      expect(await readdir(join(functionDir, 'image'))).toEqual(['blobs']);
    }
    // The packager removes its staged layouts once the adapter is done.
    await expect(readdir(layoutDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([
    'registry',
    'oci-layout',
  ] as const)('ships proxy.go as a %s container beside Go routes and preserves its matcher', async kind => {
    if (kind === 'oci-layout') {
      vi.stubEnv('VERCEL_CONTAINER_OCI_LAYOUT', '1');
      buildImage.mockImplementationOnce(async ({ layoutDir }) => {
        await mkdir(join(layoutDir, 'blobs'), { recursive: true });
        return {
          kind,
          directory: layoutDir,
          manifestDigest: layoutDigest,
        };
      });
    }
    const context = await makeContext(true, false, false, true);
    await loadAdapter().onBuildComplete(context);

    // The fixture uses the same executable for routes and middleware.
    expect(buildImage).toHaveBeenCalledTimes(1);
    const outputDir = join(context.distDir, 'output');
    const middlewareDir = join(outputDir, 'functions/_middleware.func');
    const functionConfig = JSON.parse(
      await readFile(join(middlewareDir, '.vc-config.json'), 'utf8')
    );
    expect(functionConfig).toMatchObject({
      runtime: 'container',
      runtimeLanguage: 'go',
      handler: kind === 'oci-layout' ? layoutDigest : imageRef,
      supportsResponseStreaming: true,
    });
    if (kind === 'oci-layout') {
      expect(functionConfig.image).toEqual({
        type: 'oci-layout',
        path: 'image',
      });
      expect(await readdir(join(middlewareDir, 'image'))).toEqual(['blobs']);
    } else {
      expect(functionConfig.image).toBeUndefined();
    }
    expect((await readdir(middlewareDir)).sort()).toEqual(
      kind === 'oci-layout' ? ['.vc-config.json', 'image'] : ['.vc-config.json']
    );
    expect(
      JSON.parse(
        await readFile(
          join(outputDir, 'functions/api/go-a.func/.vc-config.json'),
          'utf8'
        )
      )
    ).toMatchObject({ runtime: 'container', handler: functionConfig.handler });
    const { routes } = JSON.parse(
      await readFile(join(outputDir, 'config.json'), 'utf8')
    );
    expect(routes).toContainEqual(
      expect.objectContaining({
        middlewarePath: '/_middleware',
        src: '^/protected/.*$',
      })
    );
  });

  it('rejects separate application assets for container middleware', async () => {
    const context = await makeContext(false, false, false, true);
    const middleware = context.outputs.middleware!;
    Object.assign(middleware.assets as Record<string, string>, {
      'data/config.json': join(context.projectDir, 'package.json'),
    });

    await expect(loadAdapter().onBuildComplete(context)).rejects.toThrow(
      'cannot include separate assets'
    );
    await expect(
      readdir(join(context.distDir, 'output/functions/_middleware.func'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects container routes with separate assets without writing any Go function', async () => {
    const context = await makeContext(true, false, true);
    await expect(loadAdapter().onBuildComplete(context)).rejects.toThrow(
      'cannot include separate assets'
    );
    expect(closeBuilder).toHaveBeenCalledTimes(1);
    for (const name of ['go-a', 'go-b']) {
      await expect(
        readdir(join(context.distDir, `output/functions/api/${name}.func`))
      ).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });

  it('writes no Go function when an image fails to build', async () => {
    buildImage.mockRejectedValue(new Error('registry unavailable'));
    const context = await makeContext(true, false);
    await expect(loadAdapter().onBuildComplete(context)).rejects.toThrow(
      'registry unavailable'
    );
    expect(closeBuilder).toHaveBeenCalledTimes(1);
    for (const name of ['go-a', 'go-b']) {
      await expect(
        readdir(join(context.distDir, `output/functions/api/${name}.func`))
      ).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });

  it('keeps Node-only adapter builds independent of the Go host module', async () => {
    const context = await makeContext(false);
    await loadAdapter(false).onBuildComplete(context);
    const config = JSON.parse(
      await readFile(
        join(
          context.distDir,
          'output/functions/api/node-a.func/.vc-config.json'
        ),
        'utf8'
      )
    );
    expect(config.launcherType).toBe('Nodejs');
    expect(config.experimentalAllowBundling).toBe(true);
    expect(config.environment?.NEXT_GO_ADAPTER_ROUTING).toBeUndefined();
  });
});
