import { EventEmitter } from 'events';
import { ContainerImage } from '@vercel/build-utils';
import { createFunction } from '@vercel/fun';
import { expect, it, vi } from 'vitest';
import { executeBuild } from '../../../../src/util/dev/builder';
import type DevServer from '../../../../src/util/dev/server';
import type { BuildMatch } from '../../../../src/util/dev/types';

vi.mock('../../../../src/output-manager', () => ({
  default: {
    initialize: vi.fn(),
    isDebugEnabled: () => false,
  },
}));
vi.mock('@vercel/fun', () => ({ createFunction: vi.fn() }));
vi.mock('../../../../src/util/dev/fun-runtime', () => ({
  initializeFunRuntime: vi.fn(),
}));
vi.mock('../../../../src/builders/import-builders', () => ({
  importBuilders: vi.fn(),
}));

it('keeps container outputs and routes from the initial dev build', async () => {
  const image = new ContainerImage({
    files: {},
    runtime: 'container',
    handler: 'vercel-dev/api:dev',
    command: ['node', 'server.js'],
    environment: { PORT: '3000' },
  });
  const routes = [{ src: '/(.*)', dest: '/container' }];
  const worker = Object.assign(new EventEmitter(), {
    send: vi.fn(() =>
      queueMicrotask(() =>
        worker.emit('message', {
          type: 'buildResult',
          result: JSON.parse(
            JSON.stringify({ output: { container: image }, routes })
          ),
        })
      )
    ),
  });
  const match: BuildMatch = {
    src: 'Dockerfile',
    entrypoint: 'Dockerfile',
    use: '@vercel/container',
    builderWithPkg: {
      path: '@vercel/container',
      pkgPath: '@vercel/container/package.json',
      dynamicallyInstalled: false,
      pkg: { name: '@vercel/container' },
      builder: { version: 2, build: vi.fn() },
    },
    buildProcess: worker as unknown as BuildMatch['buildProcess'],
    buildOutput: {},
    buildResults: new Map(),
    buildTimestamp: 0,
  };
  const server = {
    cwd: process.cwd(),
    devCacheDir: '.vercel/cache',
    envConfigs: { buildEnv: {}, runEnv: {}, allEnv: {} },
    getExtensionlessFile: () => undefined,
  } as unknown as DevServer;

  await executeBuild({}, server, {}, match, null, true);

  expect(worker.send).toHaveBeenCalledWith(
    expect.objectContaining({
      buildOptions: expect.objectContaining({
        meta: expect.objectContaining({ isDev: true }),
      }),
    })
  );
  expect(match.buildOutput.container).toBeInstanceOf(ContainerImage);
  expect(match.buildOutput.container).toEqual(image);
  expect(match.buildResults.get(null)?.output.container).toBe(
    match.buildOutput.container
  );
  expect(match.buildResults.get(null)).toMatchObject({
    routes: [{ src: '^/(.*)$', dest: '/container' }],
    watch: ['Dockerfile'],
  });
  expect(createFunction).not.toHaveBeenCalled();
});
