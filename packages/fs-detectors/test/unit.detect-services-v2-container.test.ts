import { join } from 'path';
import VirtualFilesystem from './virtual-file-system';
import {
  LocalFileSystemDetector,
  detectServices,
  type ExperimentalServiceV2,
} from '../src';

const FIXTURES_DIR = join(__dirname, 'fixtures', 'services-container');

function servicesV2(services: { schema: string }[]): ExperimentalServiceV2[] {
  return services.filter(
    (s): s is ExperimentalServiceV2 => s.schema === 'experimentalServicesV2'
  );
}

async function detectFixture(fixture: string) {
  const fs = new LocalFileSystemDetector(join(FIXTURES_DIR, fixture));
  return detectServices({ fs });
}

/**
 * Container service detection for `experimentalServicesV2` / `services`.
 *
 * Each case is backed by a fixture directory under
 * `test/fixtures/services-container/`. The directory name encodes the scenario
 * and whether it should pass or fail (`pass-*` / `fail-*`), so the fixtures can
 * be shared and inspected on their own.
 *
 * Rules under test:
 *   - A supplied `entrypoint` named `Dockerfile`, `Containerfile`, or anything
 *     prefixed `Dockerfile.` / `Containerfile.` infers `runtime: "container"`.
 *   - `runtime: "container"` with no `entrypoint` auto-detects one of the four
 *     blessed names (`Dockerfile`, `Containerfile`, `Dockerfile.vercel`,
 *     `Containerfile.vercel`) in the service root.
 *   - There is no prebuilt-image-reference entrypoint anymore.
 */
describe('detectServices (services) — container detection', () => {
  describe('success cases', () => {
    it.each([
      // [fixture directory, expected resolved entrypoint, expected builder.src]
      ['pass-entrypoint-dockerfile', 'Dockerfile', 'Dockerfile'],
      ['pass-entrypoint-containerfile', 'Containerfile', 'Containerfile'],
      [
        'pass-entrypoint-containerfile-vercel',
        'Containerfile.vercel',
        'Containerfile.vercel',
      ],
      ['pass-runtime-autodetect-dockerfile', 'Dockerfile', 'Dockerfile'],
      [
        'pass-runtime-autodetect-vercel-marker',
        'Dockerfile.vercel',
        'Dockerfile.vercel',
      ],
      ['pass-runtime-and-entrypoint', 'Dockerfile', 'Dockerfile'],
      [
        'pass-entrypoint-dockerfile-suffix',
        'Dockerfile.prod',
        'Dockerfile.prod',
      ],
    ])('resolves %s to @vercel/container', async (fixture, expectedEntrypoint, expectedSrc) => {
      const result = await detectFixture(fixture);

      expect(result.errors).toEqual([]);
      const [svc] = servicesV2(result.services);
      expect(svc).toMatchObject({
        schema: 'experimentalServicesV2',
        root: '.',
        runtime: 'container',
        entrypoint: expectedEntrypoint,
      });
      expect(svc.builder.use).toBe('@vercel/container');
      expect(svc.builder.src).toBe(expectedSrc);
      // Images are gone: no prebuilt-image handler should ever be set.
      expect(svc.builder.config).not.toHaveProperty('handler');
    });

    it.each([
      'Dockerfile.worker',
      'Containerfile.scheduler',
      'worker_Dockerfile',
    ])('infers container runtime from the explicit suffixed entrypoint %s', async entrypoint => {
      const fs = new VirtualFilesystem({
        'vercel.json': JSON.stringify({
          services: { app: { root: 'app', entrypoint } },
        }),
        [`app/${entrypoint}`]: 'FROM scratch',
      });
      const result = await detectServices({ fs });

      expect(result.errors).toEqual([]);
      const [svc] = servicesV2(result.services);
      expect(svc.runtime).toBe('container');
      expect(svc.builder).toMatchObject({
        use: '@vercel/container',
        src: `app/${entrypoint}`,
      });
    });

    it('prefers a .vercel marker over a plain Dockerfile when auto-detecting', async () => {
      // Root contains both `Dockerfile.vercel` and `Dockerfile`. The `.vercel`
      // opt-in marker must win.
      const result = await detectFixture(
        'pass-runtime-autodetect-vercel-precedence'
      );

      expect(result.errors).toEqual([]);
      const [svc] = servicesV2(result.services);
      expect(svc.runtime).toBe('container');
      expect(svc.entrypoint).toBe('Dockerfile.vercel');
      expect(svc.builder.use).toBe('@vercel/container');
      expect(svc.builder.src).toBe('Dockerfile.vercel');
    });

    it('resolves a container service under a non-root service root', async () => {
      const result = await detectFixture('pass-nonroot-root');

      expect(result.errors).toEqual([]);
      const [svc] = servicesV2(result.services);
      expect(svc).toMatchObject({
        root: 'apps/api',
        runtime: 'container',
        entrypoint: 'Dockerfile',
      });
      expect(svc.builder.use).toBe('@vercel/container');
      expect(svc.builder.src).toBe('apps/api/Dockerfile');
      expect(svc.builder.config).toMatchObject({ workspace: 'apps/api' });
    });

    it('builds the stage named after `#` in the entrypoint', async () => {
      const fs = new VirtualFilesystem({
        'vercel.json': JSON.stringify({
          services: {
            web: { root: 'app', entrypoint: 'Dockerfile#web' },
            worker: {
              root: 'app',
              runtime: 'container',
              entrypoint: 'docker/Dockerfile.base#worker',
            },
          },
        }),
        'app/Dockerfile': 'FROM node:24 AS web',
        'app/docker/Dockerfile.base': 'FROM node:24 AS worker',
      });
      const result = await detectServices({ fs });

      expect(result.errors).toEqual([]);
      const [web, worker] = servicesV2(result.services);
      expect(web).toMatchObject({
        runtime: 'container',
        entrypoint: 'Dockerfile',
        builder: {
          use: '@vercel/container',
          src: 'app/Dockerfile',
          config: { buildTarget: 'web' },
        },
      });
      expect(worker).toMatchObject({
        runtime: 'container',
        entrypoint: 'docker/Dockerfile.base',
        builder: {
          src: 'app/docker/Dockerfile.base',
          config: { buildTarget: 'worker' },
        },
      });
    });

    it('builds the last stage when the entrypoint names no stage', async () => {
      const result = await detectFixture('pass-entrypoint-dockerfile');

      const [svc] = servicesV2(result.services);
      expect(svc.builder.config).not.toHaveProperty('buildTarget');
    });
  });

  describe('failure cases', () => {
    it('errors when runtime: container has no entrypoint and no Dockerfile is present', async () => {
      const result = await detectFixture('fail-runtime-no-dockerfile');

      expect(servicesV2(result.services)).toEqual([]);
      expect(result.errors[0]).toMatchObject({
        code: 'MISSING_SERVICE_CONFIG',
        serviceName: 'app',
      });
    });

    it('errors when runtime: container entrypoint is not a Dockerfile', async () => {
      const result = await detectFixture(
        'fail-runtime-entrypoint-not-dockerfile'
      );

      expect(servicesV2(result.services)).toEqual([]);
      expect(result.errors[0]).toMatchObject({
        code: 'INVALID_SERVICE_CONFIG',
        serviceName: 'app',
      });
    });

    it('does not auto-detect a non-blessed Dockerfile.* when only runtime is set', async () => {
      // Only a `Dockerfile.prod` is present. Auto-detection considers just the
      // four blessed names, so this must error rather than silently pick it up.
      const result = await detectFixture(
        'fail-runtime-autodetect-ignores-suffix'
      );

      expect(servicesV2(result.services)).toEqual([]);
      expect(result.errors[0]).toMatchObject({
        code: 'MISSING_SERVICE_CONFIG',
        serviceName: 'app',
      });
    });

    it.each([
      [
        'Dockerfile#Web',
        'Container service "app" has invalid "entrypoint" "Dockerfile#Web". A stage after `#` must start with a lowercase letter and contain only lowercase letters, digits, `.`, `_` and `-`, up to 256 characters.',
      ],
      [
        'Dockerfile#',
        'Container service "app" has invalid "entrypoint" "Dockerfile#". A stage after `#` must start with a lowercase letter and contain only lowercase letters, digits, `.`, `_` and `-`, up to 256 characters.',
      ],
      [
        'Dockerfile#a#b',
        'Container service "app" has invalid "entrypoint" "Dockerfile#a#b". A stage after `#` must start with a lowercase letter and contain only lowercase letters, digits, `.`, `_` and `-`, up to 256 characters.',
      ],
      [
        '#web',
        'Container service "app" has invalid "entrypoint" "#web". It must name a Dockerfile or Containerfile.',
      ],
      [
        'server.sh#dockerfile',
        'Container service "app" has invalid "entrypoint" "server.sh#dockerfile". It must name a Dockerfile or Containerfile.',
      ],
    ])('rejects the container entrypoint %j', async (entrypoint, message) => {
      const fs = new VirtualFilesystem({
        'vercel.json': JSON.stringify({
          services: { app: { root: '.', runtime: 'container', entrypoint } },
        }),
        Dockerfile: 'FROM scratch',
      });
      const result = await detectServices({ fs });

      expect(servicesV2(result.services)).toEqual([]);
      expect(result.errors).toEqual([
        { code: 'INVALID_SERVICE_CONFIG', message, serviceName: 'app' },
      ]);
    });
  });
});

describe('detectServices (services) — prebuilt image', () => {
  const image = 'vcr.vercel.com/acme/shop/api:v1';

  async function detect(services: Record<string, unknown>) {
    const fs = new VirtualFilesystem({
      'vercel.json': JSON.stringify({ services }),
      'apps/api/Dockerfile.vercel': 'FROM scratch',
    });
    return detectServices({ fs });
  }

  it('resolves an image without a root to @vercel/container', async () => {
    const result = await detect({ api: { image, command: './server' } });

    expect(result.errors).toEqual([]);
    const [svc] = servicesV2(result.services);
    expect(svc).toMatchObject({
      root: '.',
      runtime: 'container',
      image,
      command: ['./server'],
      builder: {
        src: '.vercel/images/api/<image>',
        use: '@vercel/container',
        config: { zeroConfig: true, handler: image, command: ['./server'] },
      },
    });
    expect(svc.entrypoint).toBeUndefined();
  });

  it('keeps the root of an image service, even with a Dockerfile in it', async () => {
    const result = await detect({ api: { root: 'apps/api/', image } });

    expect(result.errors).toEqual([]);
    const [svc] = servicesV2(result.services);
    expect(svc.root).toBe('apps/api');
    expect(svc.builder).toMatchObject({
      src: 'apps/api/.vercel/images/api/<image>',
      config: { handler: image, workspace: 'apps/api' },
    });
  });

  it('runs :latest for an image without a tag or digest', async () => {
    const result = await detect({
      api: { image: 'vcr.vercel.com/acme/shop/api' },
    });

    expect(result.errors).toEqual([]);
    const [svc] = servicesV2(result.services);
    expect(svc.image).toBe('vcr.vercel.com/acme/shop/api:latest');
    expect(svc.builder.config).toMatchObject({
      handler: 'vcr.vercel.com/acme/shop/api:latest',
    });
  });

  it.each([
    `vcr.vercel.com/acme/shop/api@sha256:${'a'.repeat(64)}`,
    `vcr.vercel.com/acme/shop/api:v1@sha256:${'a'.repeat(64)}`,
  ])('keeps the image %s as written', async ref => {
    const result = await detect({ api: { image: ref } });

    expect(result.errors).toEqual([]);
    const [svc] = servicesV2(result.services);
    expect(svc.image).toBe(ref);
    expect(svc.builder.config).toMatchObject({ handler: ref });
  });

  it('reads an image service from vercel.toml', async () => {
    const fs = new VirtualFilesystem({
      'vercel.toml': [
        '[services.api]',
        'image = "vcr.vercel.com/acme/shop/api"',
        'command = ["./server"]',
      ].join('\n'),
      // A stray marker next to an image service is not built.
      'Dockerfile.vercel': 'FROM scratch',
    });
    const result = await detectServices({ fs });

    expect(result.errors).toEqual([]);
    const [svc] = servicesV2(result.services);
    expect(svc).toMatchObject({
      root: '.',
      runtime: 'container',
      image: 'vcr.vercel.com/acme/shop/api:latest',
      command: ['./server'],
      builder: {
        src: '.vercel/images/api/<image>',
        use: '@vercel/container',
        config: { handler: 'vcr.vercel.com/acme/shop/api:latest' },
      },
    });
  });

  it('rejects functions on an image service from vercel.toml', async () => {
    const fs = new VirtualFilesystem({
      'vercel.toml': [
        '[services.api]',
        `image = "${image}"`,
        '',
        '[services.api.functions."**"]',
        'maxDuration = 60',
      ].join('\n'),
    });
    const result = await detectServices({ fs });

    expect(servicesV2(result.services)).toEqual([]);
    expect(result.errors[0]).toMatchObject({
      code: 'INVALID_SERVICE_CONFIG',
      serviceName: 'api',
    });
    expect(result.errors[0].message).toContain('can\'t set "functions"');
  });

  it('gives each image service its own builder', async () => {
    const result = await detect({ api: { image }, web: { image } });

    expect(result.errors).toEqual([]);
    const srcs = servicesV2(result.services).map(svc => svc.builder.src);
    expect(new Set(srcs).size).toBe(2);
  });

  it.each([
    [
      'a non-VCR image',
      { image: 'ghcr.io/acme/shop/api:v1' },
      'Service "api" has invalid "image": it must come from Vercel Container Registry, such as "vcr.vercel.com/<team>/<project>/<repository>:<tag>". Other registries aren\'t supported.',
    ],
    [
      'an empty tag',
      { image: 'vcr.vercel.com/acme/shop/api:' },
      'Service "api" has invalid "image": it must be in the form "vcr.vercel.com/<team>/<project>/<repository>", optionally followed by ":<tag>" or "@sha256:<digest>".',
    ],
    [
      'build settings',
      {
        image,
        entrypoint: 'Dockerfile',
        buildCommand: 'make',
        publishContainerImages: true,
      },
      'Service "api" sets "image", so it isn\'t built and can\'t set "entrypoint", "buildCommand", "publishContainerImages".',
    ],
    [
      'a non-container runtime',
      { image, runtime: 'node' },
      'Service "api" sets "image", so its "runtime" can only be "container".',
    ],
    [
      'functions',
      { image, functions: { '**': { maxDuration: 60 } } },
      'Service "api" sets "image", so it can\'t set "functions". The functions configuration isn\'t supported for image services.',
    ],
  ])('rejects an image service with %s', async (_, config, message) => {
    const result = await detect({ api: config });

    expect(servicesV2(result.services)).toEqual([]);
    expect(result.errors[0]).toMatchObject({
      code: 'INVALID_SERVICE_CONFIG',
      serviceName: 'api',
    });
    expect(result.errors[0].message).toBe(message);
  });

  it.each([
    true,
    false,
  ])('forwards publishContainerImages = %s to container builder config', async publishContainerImages => {
    const fs = new VirtualFilesystem({
      'vercel.json': JSON.stringify({
        services: {
          api: {
            root: 'api',
            runtime: 'container',
            entrypoint: 'Dockerfile',
            publishContainerImages,
          },
        },
      }),
      'api/Dockerfile': 'FROM scratch',
    });
    const result = await detectServices({ fs });

    expect(result.errors).toEqual([]);
    const [svc] = servicesV2(result.services);
    expect(svc.builder.config).toMatchObject({
      zeroConfig: true,
      workspace: 'api',
      publishContainerImages,
    });
  });
});
