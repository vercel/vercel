import { mkdtemp, mkdir, writeFile, symlink, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { createStaticPublishFilter } from '../src/static-publish-filter';
import type { Meta } from '../src/types';

async function canPublishFor(meta: Meta, publishPath: string) {
  const { canPublish } = await createStaticPublishFilter({ meta, publishPath });
  return canPublish;
}

describe('static publish filter', () => {
  let project: string;
  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    project = await mkdtemp(join(tmpdir(), 'daemon-static-'));
    for (const file of [
      'Dockerfile',
      'index.html',
      'backend/Dockerfile',
      'backend/server.py',
      'public/index.html',
      'apps/Dockerfile',
      'apps/web/dist/index.html',
    ]) {
      const path = join(project, file);
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, file);
    }
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(project, { recursive: true, force: true });
  });

  function filter(daemonRoot: string, publish: string) {
    return canPublishFor(
      {
        daemonContext: {
          projectRoot: project,
          daemons: {
            worker: {
              root: daemonRoot,
              entrypoint: 'Dockerfile',
              instances: { sfo1: 1 },
            },
          },
        },
      },
      join(project, publish)
    );
  }

  function imageDaemonFilter(root: string | undefined, publish: string) {
    return canPublishFor(
      {
        daemonContext: {
          projectRoot: project,
          daemons: {
            worker: {
              ...(root !== undefined && { root }),
              image: 'vcr.vercel.com/acme/shop/worker:v1',
              instances: { sfo1: 1 },
            },
          },
        },
      },
      join(project, publish)
    );
  }

  it('ignores a daemon that runs a prebuilt image without a root', async () => {
    const canPublish = await imageDaemonFilter(undefined, '.');
    expect(await canPublish(join(project, 'backend/server.py'))).toBe(true);
    expect(await canPublish(join(project, 'Dockerfile'))).toBe(true);
  });

  it('keeps the explicit root of a prebuilt image daemon private', async () => {
    const canPublish = await imageDaemonFilter('backend', '.');
    expect(await canPublish(join(project, 'backend/server.py'))).toBe(false);
    expect(await canPublish(join(project, 'backend/Dockerfile'))).toBe(false);
    expect(await canPublish(join(project, 'index.html'))).toBe(true);
  });

  it('rejects publishing the explicit root of a prebuilt image daemon', async () => {
    await expect(imageDaemonFilter('.', '.')).rejects.toMatchObject({
      code: 'INVALID_DAEMON_ROOT',
    });
  });

  it('accepts a missing explicit root of a prebuilt image daemon', async () => {
    const canPublish = await imageDaemonFilter('missing', '.');
    expect(await canPublish(join(project, 'backend/server.py'))).toBe(true);
  });

  it.each([
    ['.', '.'],
    ['backend', './backend/'],
    ['apps', 'apps'],
  ])('rejects publishing daemon root %s as %s', async (daemon, publish) => {
    await expect(filter(daemon, publish)).rejects.toMatchObject({
      code: 'INVALID_DAEMON_ROOT',
    });
  });

  it('excludes nested sources and preserves other files', async () => {
    const canPublish = await filter('backend', '.');
    expect(await canPublish(join(project, 'backend/server.py'))).toBe(false);
    expect(await canPublish(join(project, 'backend/Dockerfile'))).toBe(false);
    expect(await canPublish(join(project, 'index.html'))).toBe(true);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      'Warning: Skipping static files under daemon roots. To publish them intentionally, copy them into a separate build output directory.'
    );
  });

  it('allows a selected output directory in a shared context', async () => {
    expect(
      await (await filter('.', 'public'))(join(project, 'public/index.html'))
    ).toBe(true);
    expect(
      await (await filter('apps', 'apps/web/dist'))(
        join(project, 'apps/web/dist/index.html')
      )
    ).toBe(true);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it.each([
    '.',
    'backend',
  ])('still excludes daemon sources when the output directory does not exist (daemon root "%s")', async daemon => {
    const canPublish = await filter(daemon, 'missing');
    expect(await canPublish(join(project, 'backend/server.py'))).toBe(false);
  });

  it.each([
    'backend',
    '.',
  ])('excludes symlinks from public into daemon %s', async daemon => {
    await symlink(
      join(project, 'backend/server.py'),
      join(project, 'public/renamed.txt')
    );
    await symlink(join(project, 'backend'), join(project, 'public/linked'));
    const canPublish = await filter(daemon, 'public');
    expect(await canPublish(join(project, 'public/renamed.txt'))).toBe(false);
    expect(await canPublish(join(project, 'public/linked/server.py'))).toBe(
      false
    );
  });

  it('canonicalizes daemon roots, publish directories, and the project path', async () => {
    await symlink(join(project, 'backend'), join(project, 'worker'));
    await symlink(join(project, 'backend'), join(project, 'publish'));
    const canPublish = await filter('worker', '.');
    expect(await canPublish(join(project, 'backend/server.py'))).toBe(false);
    await expect(filter('worker', 'publish')).rejects.toMatchObject({
      code: 'INVALID_DAEMON_ROOT',
    });
    await symlink(project, join(project, 'alias'));
    const aliasFilter = await canPublishFor(
      {
        daemonContext: {
          projectRoot: join(project, 'alias'),
          daemons: {
            worker: {
              root: 'backend',
              entrypoint: 'Dockerfile',
              instances: {},
            },
          },
        },
      },
      join(project, 'alias')
    );
    expect(await aliasFilter(join(project, 'backend/server.py'))).toBe(false);
  });

  it('excludes Dockerfile aliases even inside an allowed public directory', async () => {
    await symlink(
      join(project, 'Dockerfile'),
      join(project, 'public/image.txt')
    );
    expect(
      await (await filter('.', 'public'))(join(project, 'public/image.txt'))
    ).toBe(false);
  });

  it('fails on unresolved source paths', async () => {
    const canPublish = await filter('backend', 'public');
    await expect(canPublish(join(project, 'missing'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('excludes directory aliases to ancestors of daemon roots without following cycles', async () => {
    await symlink(project, join(project, 'public/shared'));
    const canPublish = await filter('backend', 'public');
    expect(await canPublish(join(project, 'public/shared'))).toBe(false);
  });

  function scheduleFilter(root: string, publish: string, entrypoint?: string) {
    return createStaticPublishFilter({
      meta: {
        servicesContext: {
          projectRoot: project,
          services: [{ name: 'nightly', root, entrypoint }],
        },
      },
      publishPath: join(project, publish),
    });
  }

  async function serviceFilter(
    root: string,
    publish: string,
    entrypoint?: string
  ) {
    return (await scheduleFilter(root, publish, entrypoint)).canPublish;
  }

  it('keeps a service entrypoint private inside a shared context', async () => {
    await writeFile(join(project, 'public/Dockerfile'), 'FROM scratch');
    await writeFile(join(project, 'public/Dockerfile.txt'), 'FROM scratch');
    const canPublish = await serviceFilter('.', 'public', 'public/Dockerfile');
    expect(await canPublish(join(project, 'public/Dockerfile'))).toBe(false);
    expect(await canPublish(join(project, 'public/Dockerfile.txt'))).toBe(true);
    expect(await canPublish(join(project, 'public/index.html'))).toBe(true);
  });

  it('names a service with several entrypoints once', async () => {
    const { canPublish, report } = await createStaticPublishFilter({
      meta: {
        servicesContext: {
          projectRoot: project,
          services: ['cleanup.ts', 'digest.ts'].map(entrypoint => ({
            name: 'jobs',
            root: 'backend',
            entrypoint,
          })),
        },
      },
      publishPath: project,
    });
    expect(await canPublish(join(project, 'backend/server.py'))).toBe(false);
    report({ published: 1 });
    expect(console.warn).toHaveBeenCalledWith(
      'Warning: The app skipped static files in "." that are under the roots of other services: "jobs" (backend). To publish them, copy them into a separate output directory.'
    );
  });

  it('rejects publishing a private service root', async () => {
    await expect(serviceFilter('.', '.')).rejects.toMatchObject({
      code: 'INVALID_SERVICE_ROOT',
      message:
        'The app publishes "." as static files, but that is the root directory of service "nightly". Set outputDirectory to a directory that contains only static files.',
    });
  });

  it('excludes private service sources like daemon sources', async () => {
    const { canPublish, report } = await scheduleFilter('backend', '.');
    expect(await canPublish(join(project, 'backend/server.py'))).toBe(false);
    expect(await canPublish(join(project, 'index.html'))).toBe(true);
    report({ published: 1 });
    expect(console.warn).toHaveBeenCalledWith(
      'Warning: The app skipped static files in "." that are under the roots of other services: "nightly" (backend). To publish them, copy them into a separate output directory.'
    );
    expect(
      await (await serviceFilter('.', 'public'))(
        join(project, 'public/index.html')
      )
    ).toBe(true);
  });

  it('allows shared contexts while excluding another daemon nested in public output', async () => {
    await mkdir(join(project, 'public/worker'), { recursive: true });
    await writeFile(join(project, 'public/worker/Dockerfile'), 'FROM scratch');
    await writeFile(join(project, 'public/worker/main.py'), 'private');
    const canPublish = await canPublishFor(
      {
        daemonContext: {
          projectRoot: project,
          daemons: {
            shared: { root: '.', entrypoint: 'Dockerfile', instances: {} },
            nested: {
              root: 'public/worker',
              entrypoint: 'Dockerfile',
              instances: {},
            },
          },
        },
      },
      join(project, 'public')
    );
    expect(await canPublish(join(project, 'public/index.html'))).toBe(true);
    expect(await canPublish(join(project, 'public/worker/main.py'))).toBe(
      false
    );
  });
});

describe('static publish filter with services', () => {
  let project: string;
  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    project = await mkdtemp(join(tmpdir(), 'services-static-'));
    for (const file of [
      'index.html',
      'Dockerfile',
      'server/index.ts',
      'pysvc/main.py',
      'public/index.html',
      'web/index.html',
      'web/api/main.py',
    ]) {
      const path = join(project, file);
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, file);
    }
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(project, { recursive: true, force: true });
  });

  function filter(
    services: Record<string, string>,
    publish: string,
    serviceName = 'web',
    daemons?: Record<string, string>
  ) {
    return createStaticPublishFilter({
      meta: {
        servicesContext: {
          projectRoot: project,
          services: Object.entries(services).map(([name, root]) => ({
            name,
            root,
          })),
        },
        ...(daemons && {
          daemonContext: {
            projectRoot: project,
            daemons: Object.fromEntries(
              Object.entries(daemons).map(([name, root]) => [
                name,
                { root, entrypoint: 'Dockerfile', instances: {} },
              ])
            ),
          },
        }),
      },
      publishPath: join(project, publish),
      serviceName,
    });
  }

  const at = (file: string) => join(project, file);

  it('excludes other services nested in a root static service (BE-563)', async () => {
    const { canPublish, report } = await filter(
      { web: '.', server: 'server', pysvc: 'pysvc/' },
      '.'
    );
    expect(await canPublish(at('server/index.ts'))).toBe(false);
    expect(await canPublish(at('pysvc/main.py'))).toBe(false);
    expect(await canPublish(at('index.html'))).toBe(true);
    expect(await canPublish(at('public/index.html'))).toBe(true);
    report({ published: 2 });
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      'Warning: Service "web" skipped static files in "." that are under the roots of other services: "server" (server), "pysvc" (pysvc). To publish them, copy them into a separate output directory.'
    );
  });

  it("does not exclude the publishing service's own root", async () => {
    const { canPublish, report } = await filter(
      { web: 'web', server: 'server' },
      'web'
    );
    expect(await canPublish(at('web/index.html'))).toBe(true);
    report({ published: 1 });
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('excludes a service nested inside the output directory', async () => {
    const { canPublish } = await filter({ web: 'web', api: 'web/api' }, 'web');
    expect(await canPublish(at('web/api/main.py'))).toBe(false);
    expect(await canPublish(at('web/index.html'))).toBe(true);
  });

  it('rejects a publish directory equal to another service root', async () => {
    await expect(filter({ web: '.', api: '.' }, '.')).rejects.toMatchObject({
      code: 'INVALID_SERVICE_ROOT',
      message:
        'Service "web" publishes "." as static files, but that is the root directory of service "api". Set outputDirectory to a directory that contains only static files.',
    });
    await expect(
      filter({ web: '.', server: 'server' }, 'server')
    ).rejects.toMatchObject({ code: 'INVALID_SERVICE_ROOT' });
  });

  it('rejects a publish directory that resolves to another service root', async () => {
    await symlink(at('server'), at('backend'));
    await expect(
      filter({ web: '.', server: 'server' }, 'backend')
    ).rejects.toMatchObject({ code: 'INVALID_SERVICE_ROOT' });
  });

  it('warns when every file is under other services', async () => {
    const { canPublish, report } = await filter(
      { web: 'web', api: 'web/api' },
      'web'
    );
    expect(await canPublish(at('web/api/main.py'))).toBe(false);
    report({ published: 0 });
    expect(console.warn).toHaveBeenCalledWith(
      'Warning: Service "web" publishes no static files: every file in "web" is under the root of another service: "api" (web/api). Set outputDirectory to a directory that contains only static files.'
    );
  });

  it('allows an output directory inside another service root (shared context)', async () => {
    const { canPublish, report } = await filter(
      { web: '.', api: '.' },
      'public'
    );
    expect(await canPublish(at('public/index.html'))).toBe(true);
    report({ published: 1 });
    expect(console.warn).not.toHaveBeenCalled();

    const nested = await filter({ web: 'web', app: '.' }, 'web');
    expect(await nested.canPublish(at('web/index.html'))).toBe(true);
  });

  it('excludes symlinks into another service root', async () => {
    await symlink(at('server/index.ts'), at('public/renamed.txt'));
    await symlink(at('server'), at('public/linked'));
    const { canPublish } = await filter(
      { web: '.', server: 'server' },
      'public'
    );
    expect(await canPublish(at('public/renamed.txt'))).toBe(false);
    expect(await canPublish(at('public/linked/index.ts'))).toBe(false);
    expect(await canPublish(at('public/index.html'))).toBe(true);
  });

  it('protects a service root reached through a symlinked root', async () => {
    await symlink(at('server'), at('backend'));
    const { canPublish } = await filter({ web: '.', server: 'backend' }, '.');
    expect(await canPublish(at('server/index.ts'))).toBe(false);
  });

  it('protects every service when the publisher is not a service', async () => {
    const { canPublish, report } = await filter(
      { web: 'web', server: 'server' },
      '.',
      ''
    );
    expect(await canPublish(at('web/index.html'))).toBe(false);
    expect(await canPublish(at('server/index.ts'))).toBe(false);
    expect(await canPublish(at('index.html'))).toBe(true);
    report({ published: 1 });
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Warning: The app skipped static files in "."')
    );
  });

  it('returns glob ignore patterns for roots inside the publish directory', async () => {
    const root = await filter(
      { web: '.', server: 'server', pysvc: 'pysvc/', missing: 'missing' },
      '.'
    );
    expect(root.getIgnorePatterns().sort()).toEqual(['pysvc/**', 'server/**']);
    root.report({ published: 1 });
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('"server" (server), "pysvc" (pysvc).')
    );

    // A publish directory inside another root is published, so nothing is ignored.
    expect(
      (await filter({ web: '.', api: '.' }, 'public')).getIgnorePatterns()
    ).toEqual([]);
    expect(
      (await filter({ web: 'web', api: 'web/api' }, 'web')).getIgnorePatterns()
    ).toEqual(['api/**']);
  });

  it('leaves roots with glob characters to the per-file check', async () => {
    await mkdir(at('svc[1]'));
    await writeFile(at('svc[1]/main.py'), 'private');
    const { canPublish, getIgnorePatterns } = await filter(
      { web: '.', odd: 'svc[1]' },
      '.'
    );
    expect(getIgnorePatterns()).toEqual([]);
    expect(await canPublish(at('svc[1]/main.py'))).toBe(false);
  });

  it('is a no-op without other services or daemons', async () => {
    const { canPublish, report } = await filter({ web: '.' }, '.');
    expect(await canPublish(at('does-not-exist'))).toBe(true);
    report({ published: 0 });
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('keeps daemon behaviour alongside services', async () => {
    await expect(
      filter({ web: '.', server: 'server' }, '.', 'web', { worker: '.' })
    ).rejects.toMatchObject({ code: 'INVALID_DAEMON_ROOT' });

    await writeFile(at('pysvc/Dockerfile'), 'FROM scratch');
    const { canPublish, report } = await filter(
      { web: '.', server: 'server' },
      '.',
      'web',
      { worker: 'pysvc' }
    );
    expect(await canPublish(at('pysvc/main.py'))).toBe(false);
    expect(await canPublish(at('server/index.ts'))).toBe(false);
    report({ published: 1 });
    expect(console.warn).toHaveBeenCalledWith(
      'Warning: Skipping static files under daemon roots. To publish them intentionally, copy them into a separate build output directory.'
    );
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('"server" (server)')
    );
  });
});
