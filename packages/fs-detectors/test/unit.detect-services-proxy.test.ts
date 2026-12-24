import { detectServices } from '../src';
import { VERCEL_PLATFORM_FILES } from '../src/detect-builders';
import VirtualFilesystem from './virtual-file-system';

function vercelJson(config: object): string {
  return JSON.stringify(config);
}

const fastapiFiles = {
  'api/pyproject.toml': [
    '[project]',
    'name = "api"',
    'version = "0.0.1"',
    'dependencies = ["fastapi"]',
    '',
  ].join('\n'),
  'api/main.py': 'app = object()',
};

const expressFiles = {
  'web/package.json': JSON.stringify({ dependencies: { express: '4.0.0' } }),
  'web/index.js': '',
};

describe('detectServices (services) — service proxy', () => {
  beforeEach(() => {
    process.env.VERCEL_PYTHON_PROXY = '1';
  });

  afterEach(() => {
    delete process.env.VERCEL_PYTHON_PROXY;
  });

  async function detect(
    services: Record<string, object>,
    files: Record<string, string>
  ) {
    const fs = new VirtualFilesystem({
      'vercel.json': vercelJson({ services }),
      ...files,
    });
    return detectServices({ fs });
  }

  it('carries a valid Python proxy on the resolved service', async () => {
    const proxy = { entrypoint: 'proxy:proxy', matcher: '/api/:path*' };
    const result = await detect(
      {
        api: {
          root: 'api',
          framework: 'fastapi',
          entrypoint: 'main:app',
          proxy,
        },
      },
      { ...fastapiFiles, 'api/proxy.py': 'async def proxy(): ...' }
    );

    expect(result.errors).toEqual([]);
    expect(result.services).toEqual([
      expect.objectContaining({
        name: 'api',
        proxy,
        // The service's own builder is unchanged.
        builder: expect.objectContaining({
          src: 'api/main.py',
          use: '@vercel/python',
        }),
      }),
    ]);
  });

  it('carries a valid Node proxy on the resolved service', async () => {
    const result = await detect(
      {
        web: {
          root: 'web',
          framework: 'express',
          proxy: { entrypoint: 'proxy.ts' },
        },
      },
      { ...expressFiles, 'web/proxy.ts': 'export default () => {}' }
    );

    expect(result.errors).toEqual([]);
    expect(result.services).toEqual([
      expect.objectContaining({
        name: 'web',
        proxy: { entrypoint: 'proxy.ts' },
      }),
    ]);
  });

  it('finds the proxy of a service rooted at the project root', async () => {
    const result = await detect(
      {
        web: {
          root: '.',
          framework: 'express',
          proxy: { entrypoint: 'proxy.ts' },
        },
      },
      {
        'package.json': JSON.stringify({ dependencies: { express: '4.0.0' } }),
        'index.js': '',
        'proxy.ts': 'export default () => {}',
      }
    );

    expect(result.errors).toEqual([]);
    expect(result.services).toEqual([
      expect.objectContaining({
        name: 'web',
        proxy: { entrypoint: 'proxy.ts' },
      }),
    ]);
  });

  it('carries a valid proxy on a container service', async () => {
    const result = await detect(
      {
        box: {
          root: 'box',
          entrypoint: 'Dockerfile',
          proxy: { entrypoint: 'proxy.ts' },
        },
      },
      {
        'box/Dockerfile': 'FROM scratch',
        'box/proxy.ts': 'export default () => {}',
      }
    );

    expect(result.errors).toEqual([]);
    expect(result.services).toEqual([
      expect.objectContaining({
        name: 'box',
        proxy: { entrypoint: 'proxy.ts' },
      }),
    ]);
  });

  it('rejects a missing proxy on a container service', async () => {
    const result = await detect(
      {
        box: {
          root: 'box',
          entrypoint: 'Dockerfile',
          proxy: { entrypoint: 'proxy.ts' },
        },
      },
      { 'box/Dockerfile': 'FROM scratch' }
    );

    expect(result.errors).toEqual([
      expect.objectContaining({
        code: 'PROXY_ENTRYPOINT_NOT_FOUND',
        serviceName: 'box',
      }),
    ]);
  });

  it('rejects a proxy on an image service', async () => {
    const result = await detect(
      {
        box: {
          image: 'vcr.vercel.com/team/project/box:v1',
          proxy: { entrypoint: 'proxy.ts' },
        },
      },
      { 'proxy.ts': '' }
    );

    expect(result.errors).toEqual([
      {
        code: 'INVALID_SERVICE_CONFIG',
        message:
          'Service "box" sets "image", so it can\'t set "proxy". A proxy isn\'t supported for image services.',
        serviceName: 'box',
      },
    ]);
    expect(result.services).toEqual([]);
  });

  it('leaves the proxy unset for a service without one', async () => {
    const result = await detect(
      { web: { root: 'web', framework: 'express' } },
      expressFiles
    );

    expect(result.errors).toEqual([]);
    expect(result.services).toEqual([
      expect.objectContaining({ name: 'web', proxy: undefined }),
    ]);
  });

  it('rejects a proxy entrypoint missing from the service root', async () => {
    const result = await detect(
      {
        web: {
          root: 'web',
          framework: 'express',
          proxy: { entrypoint: 'proxy.ts' },
        },
      },
      // At the project root, not the service root.
      { ...expressFiles, 'proxy.ts': 'export default () => {}' }
    );

    expect(result.services).toEqual([]);
    expect(result.errors).toEqual([
      {
        code: 'PROXY_ENTRYPOINT_NOT_FOUND',
        message:
          'The `services.web.proxy.entrypoint` `proxy.ts` does not exist.',
        serviceName: 'web',
      },
    ]);
  });

  it('rejects an invalid proxy entrypoint', async () => {
    const result = await detect(
      {
        web: {
          root: 'web',
          framework: 'express',
          proxy: { entrypoint: '../proxy.ts' },
        },
      },
      expressFiles
    );

    expect(result.errors).toEqual([
      {
        code: 'INVALID_PROXY_ENTRYPOINT',
        message:
          'The `services.web.proxy.entrypoint` path must be relative to the service root and cannot contain traversal, query, fragment, or control characters.',
        serviceName: 'web',
      },
    ]);
  });

  it.each([
    ['without an entrypoint', {}],
    ['with an empty entrypoint', { entrypoint: '' }],
  ])('rejects a static service proxy %s', async (_case, proxy) => {
    const result = await detect(
      { site: { root: 'site', proxy } },
      { 'site/index.html': '' }
    );

    expect(result.services).toEqual([]);
    expect(result.errors).toEqual([
      {
        code: 'INVALID_PROXY',
        message:
          'The `services.site.proxy` property must contain an `entrypoint` string.',
        serviceName: 'site',
      },
    ]);
  });

  it("rejects a proxy whose runtime differs from the service's", async () => {
    const result = await detect(
      {
        web: {
          root: 'web',
          framework: 'express',
          proxy: { entrypoint: 'proxy:proxy' },
        },
      },
      { ...expressFiles, 'web/proxy.py': 'def proxy(): ...' }
    );

    expect(result.errors).toEqual([
      {
        code: 'PROXY_RUNTIME_MISMATCH',
        message:
          'The `services.web.proxy.entrypoint` `proxy:proxy` uses the python runtime, but the app uses the node runtime. The proxy and app must use the same runtime.',
        serviceName: 'web',
      },
    ]);
  });

  it.each([
    ['nextjs', 'next', 'Next.js'],
    ['astro', 'astro', 'Astro'],
  ])('rejects a proxy on a detected %s service', async (_, dependency, name) => {
    const result = await detect(
      { web: { root: 'web', proxy: { entrypoint: 'proxy.ts' } } },
      {
        'web/package.json': JSON.stringify({
          dependencies: { [dependency]: 'latest' },
        }),
        'web/proxy.ts': 'export default () => {}',
      }
    );

    expect(result.errors).toEqual([
      {
        code: 'PROXY_FRAMEWORK_CONFLICT',
        message: `The \`services.web.proxy\` property cannot be used with ${name} because the framework builds its own routing middleware.`,
        serviceName: 'web',
      },
    ]);
  });

  it('only carries the proxy of the service that declares one', async () => {
    const result = await detect(
      {
        api: {
          root: 'api',
          framework: 'fastapi',
          entrypoint: 'main:app',
          proxy: { entrypoint: 'proxy:proxy' },
        },
        web: { root: 'web', framework: 'express' },
      },
      {
        ...fastapiFiles,
        ...expressFiles,
        'api/proxy.py': 'async def proxy(): ...',
      }
    );

    expect(result.errors).toEqual([]);
    expect(result.services).toEqual([
      expect.objectContaining({
        name: 'api',
        proxy: { entrypoint: 'proxy:proxy' },
      }),
      expect.objectContaining({ name: 'web', proxy: undefined }),
    ]);
  });

  it.each([
    ['proxy.ts', 'proxy.ts'],
    ['mw.proxy:proxy', 'mw/proxy.py'],
  ])('leaves the file of the proxy %s out of a static service', async (entrypoint, file) => {
    const result = await detect(
      { site: { root: 'site', proxy: { entrypoint } } },
      { 'site/index.html': '', [`site/${file}`]: 'async def proxy(): ...' }
    );

    expect(result.errors).toEqual([]);
    expect(result.services.map(service => service.builder)).toEqual([
      {
        src: 'site/**',
        use: '@vercel/static',
        config: {
          zeroConfig: true,
          workspace: 'site',
          excludeFiles: [...VERCEL_PLATFORM_FILES, file],
        },
      },
    ]);
  });

  it('leaves the proxy file out of a static-build service', async () => {
    const result = await detect(
      {
        site: {
          root: 'site',
          buildCommand: 'make',
          outputDirectory: '.',
          proxy: { entrypoint: 'mw/proxy.ts' },
        },
      },
      { 'site/index.html': '', 'site/mw/proxy.ts': '' }
    );

    expect(result.errors).toEqual([]);
    expect(result.services.map(service => service.builder)).toEqual([
      {
        src: 'site/package.json',
        use: '@vercel/static-build',
        config: expect.objectContaining({
          excludeFiles: ['mw/proxy.ts'],
        }),
      },
    ]);
  });

  it('excludes nothing extra from a static-build service without a proxy', async () => {
    const result = await detect(
      { site: { root: 'site', buildCommand: 'make', outputDirectory: '.' } },
      { 'site/index.html': '' }
    );

    expect(result.errors).toEqual([]);
    expect(result.services[0]?.builder.config).not.toHaveProperty(
      'excludeFiles'
    );
  });
});
