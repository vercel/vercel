import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'path';
import { access, mkdir, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { LocalFileSystemDetector } from '@vercel/fs-detectors';
import { detectServices } from '@vercel-internals/service-topology';
import {
  getServicesConfigWriteBlocker,
  isExperimentalServicesEnabled,
  loadStaticVercelConfig,
  tryDetectServices,
  writeServicesConfig,
} from '../../../../src/util/projects/detect-services';

describe('tryDetectServices()', () => {
  const originalEnv = process.env.VERCEL_USE_EXPERIMENTAL_SERVICES;
  let tempDir: string;

  beforeEach(async () => {
    process.env.VERCEL_USE_EXPERIMENTAL_SERVICES = '1';
    tempDir = join(tmpdir(), `detect-services-test-${Date.now()}`);
    await mkdir(tempDir, { recursive: true });
  });

  afterEach(async () => {
    if (originalEnv === undefined) {
      delete process.env.VERCEL_USE_EXPERIMENTAL_SERVICES;
    } else {
      process.env.VERCEL_USE_EXPERIMENTAL_SERVICES = originalEnv;
    }
    await rm(tempDir, { recursive: true, force: true });
  });

  it('should return null when no vercel.json exists and no service found', async () => {
    const result = await tryDetectServices(tempDir);
    expect(result).toBeNull();
  });

  it('should return null for root-only project with no backend', async () => {
    await writeFile(
      join(tempDir, 'package.json'),
      JSON.stringify({ dependencies: { next: '14.0.0' } })
    );

    const result = await tryDetectServices(tempDir);
    expect(result).toBeNull();
  });

  it('should return null when vercel.json has no services and no service found', async () => {
    await writeFile(
      join(tempDir, 'vercel.json'),
      JSON.stringify({ buildCommand: 'npm run build' })
    );

    const result = await tryDetectServices(tempDir);
    expect(result).toBeNull();
  });

  it('should return services when configured', async () => {
    await mkdir(join(tempDir, 'api'), { recursive: true });
    await writeFile(
      join(tempDir, 'vercel.json'),
      JSON.stringify({
        experimentalServices: {
          frontend: { framework: 'nextjs', mount: '/' },
          backend: { entrypoint: 'api/index.py', mount: '/api' },
        },
      })
    );
    await writeFile(
      join(tempDir, 'api/index.py'),
      'def app():\n  return None\n'
    );

    const result = await tryDetectServices(tempDir);
    expect(result).not.toBeNull();
    expect(result?.services).toHaveLength(2);
    expect(result?.services.find(s => s.name === 'frontend')).toMatchObject({
      name: 'frontend',
      framework: 'nextjs',
      routePrefix: '/',
    });
    expect(result?.services.find(s => s.name === 'backend')).toMatchObject({
      name: 'backend',
      entrypoint: 'api/index.py',
      routePrefix: '/api',
    });
  });

  it('should return services from an already-loaded config', async () => {
    delete process.env.VERCEL_USE_EXPERIMENTAL_SERVICES;
    await mkdir(join(tempDir, 'apps/web'), { recursive: true });

    const result = await tryDetectServices(tempDir, {
      services: {
        web: {
          root: 'apps/web',
          framework: 'nextjs',
          devCommand: 'next dev',
        },
      },
    });
    expect(result?.services).toHaveLength(1);
    expect(result?.services[0]).toMatchObject({
      name: 'web',
      root: 'apps/web',
      framework: 'nextjs',
      devCommand: 'next dev',
    });
  });

  it('should return services when configured via vercel.toml', async () => {
    await mkdir(join(tempDir, 'api'), { recursive: true });
    await writeFile(
      join(tempDir, 'vercel.toml'),
      `[experimentalServices.frontend]
framework = "nextjs"
mount = "/"

[experimentalServices.backend]
entrypoint = "api/index.py"
mount = "/api"`
    );
    await writeFile(
      join(tempDir, 'api/index.py'),
      'def app():\n  return None\n'
    );

    const result = await tryDetectServices(tempDir);
    expect(result).not.toBeNull();
    expect(result?.services).toHaveLength(2);
    expect(result?.services.find(s => s.name === 'frontend')).toMatchObject({
      name: 'frontend',
      framework: 'nextjs',
      routePrefix: '/',
    });
    expect(result?.services.find(s => s.name === 'backend')).toMatchObject({
      name: 'backend',
      entrypoint: 'api/index.py',
      routePrefix: '/api',
    });
  });

  it('should return validation errors for invalid services', async () => {
    await writeFile(
      join(tempDir, 'vercel.json'),
      JSON.stringify({
        experimentalServices: {
          // Missing mount for web service
          'invalid-service': { entrypoint: 'index.ts' },
        },
      })
    );

    const result = await tryDetectServices(tempDir);
    expect(result).not.toBeNull();
    expect(result?.services).toHaveLength(0);
    expect(result?.errors.length).toBeGreaterThan(0);
  });

  it('should report builds as a blocker for inferred services config writes', async () => {
    delete process.env.VERCEL_USE_EXPERIMENTAL_SERVICES;
    await mkdir(join(tempDir, 'services/api'), { recursive: true });
    await writeFile(
      join(tempDir, 'package.json'),
      JSON.stringify({ dependencies: { next: '14.0.0' } })
    );
    await writeFile(
      join(tempDir, 'vercel.json'),
      JSON.stringify({
        builds: [{ src: 'package.json', use: '@vercel/next' }],
      })
    );
    await writeFile(
      join(tempDir, 'services/api/requirements.txt'),
      'fastapi\n'
    );
    await writeFile(
      join(tempDir, 'services/api/index.py'),
      'from fastapi import FastAPI\napp = FastAPI()\n'
    );

    const result = await detectServices({
      fs: new LocalFileSystemDetector(tempDir),
    });

    expect(result.inferred?.source).toBe('layout');
    await expect(
      getServicesConfigWriteBlocker(tempDir, result.inferred!.config)
    ).resolves.toBe('builds');
  });

  it('should write inferred services config into vercel.json', async () => {
    await writeFile(
      join(tempDir, 'vercel.json'),
      JSON.stringify({ cleanUrls: true })
    );

    await writeServicesConfig(tempDir, {
      frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
      api: {
        root: 'services/api',
        entrypoint: 'services/api',
        mountPath: '/api/api',
      },
    });

    const vercelConfig = JSON.parse(
      await readFile(join(tempDir, 'vercel.json'), 'utf8')
    );
    expect(vercelConfig).toEqual({
      cleanUrls: true,
      services: {
        frontend: { root: '.', framework: 'nextjs' },
        api: {
          root: 'services/api',
          entrypoint: 'services/api',
        },
      },
      rewrites: [
        {
          source: '/api/api(/.*)?',
          destination: { type: 'service', service: 'api' },
        },
        {
          source: '/(.*)',
          destination: { type: 'service', service: 'frontend' },
        },
      ],
    });
  });

  it('should write services config into the --local-config file, leaving vercel.json unchanged', async () => {
    const checkoutConfig = JSON.stringify({ cleanUrls: true });
    await writeFile(join(tempDir, 'vercel.json'), checkoutConfig);
    const localConfigPath = join(tempDir, 'custom.json');
    await writeFile(localConfigPath, JSON.stringify({ trailingSlash: false }));

    const argv = process.argv;
    process.argv = [...argv.slice(0, 2), '--local-config', localConfigPath];
    let configFileName = '';
    try {
      ({ configFileName } = await writeServicesConfig(tempDir, {
        frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
      }));
    } finally {
      process.argv = argv;
    }

    expect(configFileName).toBe('custom.json');
    expect(JSON.parse(await readFile(localConfigPath, 'utf8'))).toMatchObject({
      trailingSlash: false,
      services: { frontend: { root: '.', framework: 'nextjs' } },
    });
    expect(await readFile(join(tempDir, 'vercel.json'), 'utf8')).toBe(
      checkoutConfig
    );
  });

  it('should preserve authored schedules when writing services config', async () => {
    const schedules = {
      nightly: {
        schedule: '0 0 * * *',
        path: '/api/nightly',
        timezone: 'America/New_York',
        jitter: 5,
      },
      hourly: { schedule: '0 * * * *', topic: 'jobs' },
    };
    await writeFile(
      join(tempDir, 'vercel.json'),
      JSON.stringify({ schedules })
    );

    await writeServicesConfig(tempDir, {
      frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
    });

    const vercelConfig = JSON.parse(
      await readFile(join(tempDir, 'vercel.json'), 'utf8')
    );
    expect(vercelConfig.schedules).toEqual(schedules);
  });

  it('should preserve buildCommand in written services config', async () => {
    await writeFile(join(tempDir, 'vercel.json'), '{}');

    await writeServicesConfig(tempDir, {
      frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
      api: {
        root: 'api',
        entrypoint: 'main:app',
        runtime: 'python',
        buildCommand: 'pip install -r requirements.txt',
        mountPath: '/_/api',
      },
    });

    const vercelConfig = JSON.parse(
      await readFile(join(tempDir, 'vercel.json'), 'utf8')
    );
    // buildCommand is preserved; runtime is omitted because
    // the V2 resolver can infer it from the framework/entrypoint.
    expect(vercelConfig.services.api).toEqual({
      root: 'api',
      entrypoint: 'main:app',
      buildCommand: 'pip install -r requirements.txt',
    });
    expect(vercelConfig.services.frontend).toEqual({
      root: '.',
      framework: 'nextjs',
    });
  });

  it('should combine preDeployCommand into buildCommand', async () => {
    await writeFile(join(tempDir, 'vercel.json'), '{}');

    await writeServicesConfig(tempDir, {
      web: {
        root: '.',
        framework: 'nextjs',
        buildCommand: 'npm run build',
        preDeployCommand: 'npm run db:migrate',
        mountPath: '/',
      },
    });

    const vercelConfig = JSON.parse(
      await readFile(join(tempDir, 'vercel.json'), 'utf8')
    );
    expect(vercelConfig.services.web.buildCommand).toBe(
      'npm run build && npm run db:migrate'
    );
  });

  it('should use preDeployCommand as buildCommand when no buildCommand', async () => {
    await writeFile(join(tempDir, 'vercel.json'), '{}');

    await writeServicesConfig(tempDir, {
      api: {
        root: 'api',
        preDeployCommand: 'python manage.py migrate',
        mountPath: '/_/api',
      },
    });

    const vercelConfig = JSON.parse(
      await readFile(join(tempDir, 'vercel.json'), 'utf8')
    );
    expect(vercelConfig.services.api.buildCommand).toBe(
      'python manage.py migrate'
    );
  });

  it('should write inferred services config into vercel.toml', async () => {
    await writeFile(
      join(tempDir, 'vercel.toml'),
      'buildCommand = "npm run build"\n'
    );

    const { configFileName } = await writeServicesConfig(tempDir, {
      frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
      api: {
        root: 'services/api',
        entrypoint: 'services/api',
        mountPath: '/api/api',
      },
    });

    expect(configFileName).toBe('vercel.toml');
    const content = await readFile(join(tempDir, 'vercel.toml'), 'utf8');
    expect(content).toContain('buildCommand = "npm run build"');
    expect(content).toContain('[services.frontend]');
    expect(content).toContain('framework = "nextjs"');
    expect(content).toContain('[services.api]');
    expect(content).toContain('entrypoint = "services/api"');
  });

  it('should write services config into empty vercel.toml', async () => {
    await writeFile(join(tempDir, 'vercel.toml'), '');

    const { configFileName } = await writeServicesConfig(tempDir, {
      frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
    });

    expect(configFileName).toBe('vercel.toml');
    const content = await readFile(join(tempDir, 'vercel.toml'), 'utf8');
    expect(content).toContain('[services.frontend]');
    expect(content).toContain('framework = "nextjs"');
    // Should not start with a blank line
    expect(content).not.toMatch(/^\n/);
  });

  it('should throw when vercel.toml already has services', async () => {
    await writeFile(
      join(tempDir, 'vercel.toml'),
      `[services.existing]\nroot = "existing"\nframework = "nextjs"\n`
    );

    await expect(
      writeServicesConfig(tempDir, {
        frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
      })
    ).rejects.toThrow(
      'Cannot automatically update vercel.toml: key "services" already exists.'
    );
  });

  it('should preserve comments in vercel.toml when writing services config', async () => {
    const existingContent = [
      '# This is my project config',
      'buildCommand = "npm run build" # custom build',
      '',
      '# Output settings',
      'outputDirectory = "dist"',
      '',
    ].join('\n');
    await writeFile(join(tempDir, 'vercel.toml'), existingContent);

    await writeServicesConfig(tempDir, {
      frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
    });

    const content = await readFile(join(tempDir, 'vercel.toml'), 'utf8');
    expect(content).toContain('# This is my project config');
    expect(content).toContain('buildCommand = "npm run build" # custom build');
    expect(content).toContain('# Output settings');
    expect(content).toContain('outputDirectory = "dist"');
    expect(content).toContain('[services.frontend]');
  });

  it('should separate existing and new content with a double newline in vercel.toml', async () => {
    await writeFile(
      join(tempDir, 'vercel.toml'),
      'buildCommand = "npm run build"\n'
    );

    await writeServicesConfig(tempDir, {
      frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
    });

    const content = await readFile(join(tempDir, 'vercel.toml'), 'utf8');
    expect(content).toMatch(/buildCommand = "npm run build"\n\n\[services/);
  });

  it('should trim trailing newlines from existing vercel.toml before appending', async () => {
    await writeFile(
      join(tempDir, 'vercel.toml'),
      'buildCommand = "npm run build"\n\n\n'
    );

    await writeServicesConfig(tempDir, {
      frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
    });

    const content = await readFile(join(tempDir, 'vercel.toml'), 'utf8');
    // Should have exactly one blank line between old and new, not multiple
    expect(content).not.toMatch(/buildCommand = "npm run build"\n\n\n/);
    expect(content).toMatch(/buildCommand = "npm run build"\n\n\[services/);
  });

  it('should treat whitespace-only vercel.toml as empty', async () => {
    await writeFile(join(tempDir, 'vercel.toml'), '   \n\n  \n');

    await writeServicesConfig(tempDir, {
      frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
    });

    const content = await readFile(join(tempDir, 'vercel.toml'), 'utf8');
    // Should not start with whitespace from the original file
    expect(content).toMatch(/^\[services/);
  });

  it('should not report vercel.toml key overlap as a services config write blocker', async () => {
    await writeFile(
      join(tempDir, 'vercel.toml'),
      `[services.existing]\nroot = "existing"\nframework = "nextjs"\n`
    );

    const blocker = await getServicesConfigWriteBlocker(tempDir, {
      frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
    });
    // Overlap errors are not mapped to 'builds' or 'functions' blockers
    expect(blocker).toBeNull();
  });

  it('should write to vercel.toml when it exists', async () => {
    await writeFile(
      join(tempDir, 'vercel.toml'),
      'buildCommand = "npm run build"\n'
    );

    // TOML config support is always enabled, so writeServicesConfig
    // appends the detected services config to the existing vercel.toml file.
    const { configFileName } = await writeServicesConfig(tempDir, {
      frontend: { root: '.', framework: 'nextjs', mountPath: '/' },
    });
    expect(configFileName).toBe('vercel.toml');
  });

  describe('without VERCEL_USE_EXPERIMENTAL_SERVICES env var', () => {
    beforeEach(() => {
      delete process.env.VERCEL_USE_EXPERIMENTAL_SERVICES;
    });

    it('should return services when vercel.json has experimentalServices', async () => {
      await mkdir(join(tempDir, 'api'), { recursive: true });
      await writeFile(
        join(tempDir, 'vercel.json'),
        JSON.stringify({
          experimentalServices: {
            frontend: { framework: 'nextjs', mount: '/' },
            backend: { entrypoint: 'api/index.py', mount: '/api' },
          },
        })
      );
      await writeFile(
        join(tempDir, 'api/index.py'),
        'def app():\n  return None\n'
      );

      const result = await tryDetectServices(tempDir);
      expect(result).not.toBeNull();
      expect(result?.services).toHaveLength(2);
    });

    it('should return services when vercel.json has services', async () => {
      await mkdir(join(tempDir, 'backend'), { recursive: true });
      await writeFile(
        join(tempDir, 'vercel.json'),
        JSON.stringify({
          services: {
            backend: { root: 'backend', entrypoint: 'index.py' },
          },
        })
      );
      await writeFile(
        join(tempDir, 'backend/index.py'),
        'def app():\n  return None\n'
      );

      const result = await tryDetectServices(tempDir);
      expect(result).not.toBeNull();
      expect(result?.services).toHaveLength(1);
      expect(result?.services[0].schema).toBe('experimentalServicesV2');
    });

    it('should return null when vercel.json has no services', async () => {
      await writeFile(
        join(tempDir, 'vercel.json'),
        JSON.stringify({ buildCommand: 'npm run build' })
      );

      const result = await tryDetectServices(tempDir);
      expect(result).toBeNull();
    });

    it('should return null when no vercel.json exists', async () => {
      const result = await tryDetectServices(tempDir);
      expect(result).toBeNull();
    });
  });

  describe('isExperimentalServicesEnabled()', () => {
    beforeEach(() => {
      delete process.env.VERCEL_USE_EXPERIMENTAL_SERVICES;
    });

    it('should return true when vercel.json has experimentalServices', async () => {
      await writeFile(
        join(tempDir, 'vercel.json'),
        JSON.stringify({
          experimentalServices: {
            frontend: { framework: 'nextjs', mount: '/' },
          },
        })
      );

      await expect(isExperimentalServicesEnabled(tempDir)).resolves.toBe(true);
    });

    it('should return true when env var is set', async () => {
      process.env.VERCEL_USE_EXPERIMENTAL_SERVICES = '1';
      await expect(isExperimentalServicesEnabled(tempDir)).resolves.toBe(true);
    });

    it('should return false when vercel.json has no services', async () => {
      await writeFile(
        join(tempDir, 'vercel.json'),
        JSON.stringify({ buildCommand: 'npm run build' })
      );

      await expect(isExperimentalServicesEnabled(tempDir)).resolves.toBe(false);
    });

    it('should return false when no vercel.json exists', async () => {
      await expect(isExperimentalServicesEnabled(tempDir)).resolves.toBe(false);
    });

    it('should return true when vercel.ts has experimentalServices', async () => {
      await writeFile(
        join(tempDir, 'vercel.ts'),
        `export default {
          experimentalServices: {
            frontend: { framework: 'nextjs', mount: '/' },
          },
        };`
      );

      await expect(isExperimentalServicesEnabled(tempDir)).resolves.toBe(true);
    });

    it('should return true when vercel.json has services', async () => {
      await writeFile(
        join(tempDir, 'vercel.json'),
        JSON.stringify({
          services: {
            frontend: { root: 'frontend', framework: 'nextjs' },
          },
        })
      );

      await expect(isExperimentalServicesEnabled(tempDir)).resolves.toBe(true);
    });

    it('should return true when vercel.toml has experimentalServices', async () => {
      await writeFile(
        join(tempDir, 'vercel.toml'),
        `[experimentalServices.frontend]
framework = "nextjs"
mount = "/"`
      );

      await expect(isExperimentalServicesEnabled(tempDir)).resolves.toBe(true);
    });

    it('should return false when vercel.toml has no services', async () => {
      await writeFile(
        join(tempDir, 'vercel.toml'),
        `buildCommand = "npm run build"`
      );

      await expect(isExperimentalServicesEnabled(tempDir)).resolves.toBe(false);
    });

    it('should read declarative services when config execution is off', async () => {
      await writeFile(
        join(tempDir, 'vercel.json'),
        JSON.stringify({
          services: {
            frontend: { root: 'frontend', framework: 'nextjs' },
          },
        })
      );

      await expect(
        isExperimentalServicesEnabled(tempDir, { allowConfigExecution: false })
      ).resolves.toBe(true);
    });

    it('should not compile vercel.ts when config execution is off', async () => {
      await writeFile(
        join(tempDir, 'vercel.ts'),
        `export default {
          services: {
            frontend: { root: 'frontend', framework: 'nextjs' },
          },
        };`
      );

      await expect(
        isExperimentalServicesEnabled(tempDir, { allowConfigExecution: false })
      ).resolves.toBe(false);
      await expect(
        access(join(tempDir, '.vercel', 'vercel.json'))
      ).rejects.toThrow();
    });
  });

  describe('loadStaticVercelConfig()', () => {
    it('should read vercel.json', async () => {
      await writeFile(
        join(tempDir, 'vercel.json'),
        JSON.stringify({ services: { api: { root: 'api' } } })
      );

      await expect(loadStaticVercelConfig(tempDir)).resolves.toEqual({
        services: { api: { root: 'api' } },
      });
    });

    it('should read vercel.toml', async () => {
      await writeFile(
        join(tempDir, 'vercel.toml'),
        `[services.api]\nroot = "api"`
      );

      await expect(loadStaticVercelConfig(tempDir)).resolves.toEqual({
        services: { api: { root: 'api' } },
      });
    });

    it('should read the compiled .vercel/vercel.json', async () => {
      await mkdir(join(tempDir, '.vercel'), { recursive: true });
      await writeFile(
        join(tempDir, '.vercel', 'vercel.json'),
        JSON.stringify({ services: { api: { root: 'api' } } })
      );

      await expect(loadStaticVercelConfig(tempDir)).resolves.toEqual({
        services: { api: { root: 'api' } },
      });
    });

    it('should prefer vercel.toml to an older compiled .vercel/vercel.json', async () => {
      await mkdir(join(tempDir, '.vercel'), { recursive: true });
      await writeFile(
        join(tempDir, '.vercel', 'vercel.json'),
        JSON.stringify({ cleanUrls: true })
      );
      await writeFile(
        join(tempDir, 'vercel.toml'),
        `[services.api]\nroot = "api"`
      );

      await expect(loadStaticVercelConfig(tempDir)).resolves.toEqual({
        services: { api: { root: 'api' } },
      });
    });

    it('should return null when the config needs evaluation', async () => {
      await writeFile(
        join(tempDir, 'vercel.ts'),
        `export default { services: { api: { root: 'api' } } };`
      );

      await expect(loadStaticVercelConfig(tempDir)).resolves.toBeNull();
    });
  });
});
