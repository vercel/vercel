import { detectServices, autoDetectServices } from '../src';
import type { DetectEntrypointFn } from '@vercel/build-utils';
import VirtualFilesystem from './virtual-file-system';

describe('autoDetectServices', () => {
  describe('Frontend at root, backend in backend/', () => {
    it('should detect Next.js at root and FastAPI in backend/', async () => {
      const fs = new VirtualFilesystem({
        'package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
        'backend/pyproject.toml': '[project]\ndependencies = ["fastapi"]',
        'backend/main.py': 'from fastapi import FastAPI\napp = FastAPI()',
      });

      const result = await autoDetectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.services).not.toBeNull();
      expect(result.services!.frontend).toMatchObject({
        root: '.',
        framework: 'nextjs',
      });
      expect(result.services!.frontend!.entrypoint).toBeUndefined();
      expect(result.services!.backend).toMatchObject({
        root: 'backend',
        framework: 'fastapi',
      });
    });

    it('should return null for root-only Next.js with no backend', async () => {
      const fs = new VirtualFilesystem({
        'package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
      });

      const result = await autoDetectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.services).toBeNull();
    });

    it('should not add backend service if backend/ dir exists but has no framework', async () => {
      const fs = new VirtualFilesystem({
        'package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
        'backend/README.md': '# Backend',
      });

      const result = await autoDetectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.services).toBeNull();
    });
  });

  describe('Frontend in frontend/, backend in backend/', () => {
    it('should detect Next.js in frontend/ and FastAPI in backend/', async () => {
      const fs = new VirtualFilesystem({
        'frontend/package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
        'backend/pyproject.toml': '[project]\ndependencies = ["fastapi"]',
        'backend/main.py': 'from fastapi import FastAPI\napp = FastAPI()',
      });

      const result = await autoDetectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.services).not.toBeNull();
      expect(result.services!.frontend).toMatchObject({
        root: 'frontend',
        framework: 'nextjs',
      });
      expect(result.services!.backend).toMatchObject({
        root: 'backend',
        framework: 'fastapi',
      });
    });

    it('should error when frontend in frontend/ has no backend', async () => {
      const fs = new VirtualFilesystem({
        'frontend/package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
      });

      const result = await autoDetectServices({ fs });

      expect(result.services).toBeNull();
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].code).toBe('NO_BACKEND_SERVICES');
      expect(result.errors[0].message).toContain('frontend/');
    });

    it('should error when multiple frameworks detected in frontend/', async () => {
      const fs = new VirtualFilesystem({
        'frontend/package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
            gatsby: '5.0.0',
          },
        }),
      });

      const result = await autoDetectServices({ fs });

      expect(result.services).toBeNull();
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].code).toBe('MULTIPLE_FRAMEWORKS_SERVICE');
      expect(result.errors[0].message).toContain('frontend/');
    });
  });

  describe('Frontend with backend in services/', () => {
    it('should detect frontend/ and multiple services in services/', async () => {
      const fs = new VirtualFilesystem({
        'frontend/package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
        'services/service-a/pyproject.toml':
          '[project]\ndependencies = ["fastapi"]',
        'services/service-a/main.py': 'from fastapi import FastAPI',
        'services/service-b/requirements.txt': 'flask',
        'services/service-b/index.py': 'from flask import Flask',
      });

      const result = await autoDetectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.services).not.toBeNull();
      expect(Object.keys(result.services!)).toHaveLength(3);

      expect(result.services!.frontend).toMatchObject({
        root: 'frontend',
        framework: 'nextjs',
      });
      expect(result.services!['service-a']).toMatchObject({
        root: 'services/service-a',
        framework: 'fastapi',
      });
      expect(result.services!['service-b']).toMatchObject({
        root: 'services/service-b',
        framework: 'flask',
      });
    });

    it('should detect root frontend and services/', async () => {
      const fs = new VirtualFilesystem({
        'package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
        'services/api/pyproject.toml': '[project]\ndependencies = ["fastapi"]',
        'services/api/main.py': 'from fastapi import FastAPI',
      });

      const result = await autoDetectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.services).not.toBeNull();
      expect(Object.keys(result.services!)).toHaveLength(2);

      expect(result.services!.frontend).toMatchObject({
        root: '.',
        framework: 'nextjs',
      });
      expect(result.services!.frontend!.entrypoint).toBeUndefined();
      expect(result.services!.api).toMatchObject({
        root: 'services/api',
        framework: 'fastapi',
      });
    });

    it('should skip subdirectories in services/ with no framework', async () => {
      const fs = new VirtualFilesystem({
        'frontend/package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
        'services/api/pyproject.toml': '[project]\ndependencies = ["fastapi"]',
        'services/shared/README.md': '# Shared utilities',
      });

      const result = await autoDetectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.services).not.toBeNull();
      expect(Object.keys(result.services!)).toHaveLength(2);
      expect(result.services!.frontend).toBeDefined();
      expect(result.services!.api).toBeDefined();
      expect(result.services!.shared).toBeUndefined();
    });

    it('should error when multiple frameworks detected in a service', async () => {
      const fs = new VirtualFilesystem({
        'frontend/package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
        'services/api/requirements.txt': 'flask\nfastapi',
      });

      const result = await autoDetectServices({ fs });

      expect(result.services).toBeNull();
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].code).toBe('MULTIPLE_FRAMEWORKS_SERVICE');
      expect(result.errors[0].message).toContain('services/api');
    });
  });

  describe('Frontend in apps/web/ monorepo + services/', () => {
    it('should detect apps/web/ and multiple services in services/', async () => {
      const fs = new VirtualFilesystem({
        'apps/web/package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
        'services/auth/pyproject.toml': '[project]\ndependencies = ["fastapi"]',
        'services/auth/main.py': 'from fastapi import FastAPI',
        'services/payments/pyproject.toml':
          '[project]\ndependencies = ["fastapi"]',
        'services/payments/main.py': 'from fastapi import FastAPI',
        'services/notifications/requirements.txt': 'flask',
      });

      const result = await autoDetectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.services).not.toBeNull();
      expect(Object.keys(result.services!)).toHaveLength(4);

      expect(result.services!.web).toMatchObject({
        root: 'apps/web',
        framework: 'nextjs',
      });
      expect(result.services!.auth).toMatchObject({
        root: 'services/auth',
        framework: 'fastapi',
      });
      expect(result.services!.payments).toMatchObject({
        root: 'services/payments',
        framework: 'fastapi',
      });
      expect(result.services!.notifications).toMatchObject({
        root: 'services/notifications',
        framework: 'flask',
      });
    });

    it('should error when multiple frameworks detected in apps/web/', async () => {
      const fs = new VirtualFilesystem({
        'apps/web/package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
            gatsby: '5.0.0',
          },
        }),
      });

      const result = await autoDetectServices({ fs });

      expect(result.services).toBeNull();
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].code).toBe('MULTIPLE_FRAMEWORKS_SERVICE');
      expect(result.errors[0].message).toContain('apps/web');
    });
  });

  describe('NestJS backend that also depends on its platform adapter', () => {
    it.each([
      ['express', 'src/index.ts', 'import express from "express";'],
      ['fastify', 'src/server.ts', 'import Fastify from "fastify";'],
    ])('should detect NestJS (not %s) in backend/', async (adapter, adapterFile, adapterContent) => {
      const fs = new VirtualFilesystem({
        'package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
        'backend/package.json': JSON.stringify({
          dependencies: {
            '@nestjs/core': '^11.0.0',
            [adapter]: '^5.0.0',
          },
        }),
        'backend/src/main.ts':
          'import { NestFactory } from "@nestjs/core";\nbootstrap();',
        [`backend/${adapterFile}`]: adapterContent,
      });

      const result = await autoDetectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.services!.backend).toMatchObject({
        root: 'backend',
        framework: 'nestjs',
      });
    });
  });

  describe('error cases', () => {
    it('should error when multiple frameworks detected at root', async () => {
      const fs = new VirtualFilesystem({
        'package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
            gatsby: '5.0.0',
          },
        }),
      });

      const result = await autoDetectServices({ fs });

      expect(result.services).toBeNull();
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].code).toBe('MULTIPLE_FRAMEWORKS_ROOT');
      expect(result.errors[0].message).toContain('Multiple frameworks');
    });

    it('should error when multiple frameworks detected in backend', async () => {
      const fs = new VirtualFilesystem({
        'package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
        'backend/requirements.txt': 'flask\nfastapi',
      });

      const result = await autoDetectServices({ fs });

      expect(result.services).toBeNull();
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].code).toBe('MULTIPLE_FRAMEWORKS_SERVICE');
      expect(result.errors[0].message).toContain('backend');
    });

    it('should error when service name conflicts between backend/ and services/backend/', async () => {
      const fs = new VirtualFilesystem({
        'package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
        'backend/pyproject.toml': '[project]\ndependencies = ["fastapi"]',
        'backend/main.py': 'from fastapi import FastAPI',
        'services/backend/requirements.txt': 'flask',
        'services/backend/index.py': 'from flask import Flask',
      });

      const result = await autoDetectServices({ fs });

      expect(result.services).toBeNull();
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].code).toBe('SERVICE_NAME_CONFLICT');
      expect(result.errors[0].message).toContain('backend');
      expect(result.errors[0].message).toContain('services/backend');
    });
  });
});

describe('detectServices with auto-detection', () => {
  describe('explicit config takes precedence', () => {
    it('should use explicit experimentalServices when configured', async () => {
      const fs = new VirtualFilesystem({
        'vercel.json': JSON.stringify({
          experimentalServices: {
            api: {
              entrypoint: 'src/index.ts',
              routePrefix: '/api',
            },
          },
        }),
        'src/index.ts': 'export default {}',
        'package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
      });

      const result = await detectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(result.source).toBe('configured');
      expect(result.services).toHaveLength(1);
      expect(result.services[0].name).toBe('api');
      expect(result.services[0]).toHaveProperty('routePrefix', '/api');
      expect(result.services[0]).toHaveProperty(
        'routePrefixSource',
        'configured'
      );
    });
  });

  describe('SvelteKit in frontend/, backend in backend/', () => {
    it('should detect SvelteKit in frontend/ and FastAPI in backend/', async () => {
      const fs = new VirtualFilesystem({
        'frontend/package.json': JSON.stringify({
          devDependencies: {
            '@sveltejs/adapter-auto': '^6.0.0',
            '@sveltejs/kit': '^2.0.0',
            svelte: '^5.0.0',
          },
        }),
        'backend/pyproject.toml': '[project]\ndependencies = ["fastapi"]',
        'backend/main.py': 'from fastapi import FastAPI\napp = FastAPI()',
      });

      const result = await autoDetectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.services).not.toBeNull();
      expect(result.services!.frontend).toMatchObject({
        root: 'frontend',
        framework: 'sveltekit-1',
      });
      expect(result.services!.backend).toMatchObject({
        root: 'backend',
        framework: 'fastapi',
      });
    });
  });

  describe('SvelteKit at root, backend in backend/', () => {
    it('should detect SvelteKit in frontend/ and FastAPI in backend/', async () => {
      const fs = new VirtualFilesystem({
        'package.json': JSON.stringify({
          devDependencies: {
            '@sveltejs/adapter-auto': '^6.0.0',
            '@sveltejs/kit': '^2.0.0',
            svelte: '^5.0.0',
          },
        }),
        'backend/pyproject.toml': '[project]\ndependencies = ["fastapi"]',
        'backend/main.py': 'from fastapi import FastAPI\napp = FastAPI()',
      });

      const result = await autoDetectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.services).not.toBeNull();
      expect(result.services!.frontend).toMatchObject({
        root: '.',
        framework: 'sveltekit-1',
      });
      expect(result.services!.backend).toMatchObject({
        root: 'backend',
        framework: 'fastapi',
      });
    });
  });

  describe('auto-detection fallback', () => {
    it('should return no services for root-only project without experimentalServices', async () => {
      const fs = new VirtualFilesystem({
        'vercel.json': JSON.stringify({
          buildCommand: 'npm run build',
        }),
        'package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
      });

      const result = await detectServices({ fs });

      expect(result.source).toBe('auto-detected');
      expect(result.services).toHaveLength(0);
      expect(result.errors).toEqual([
        {
          code: 'NO_SERVICES_CONFIGURED',
          message: 'No services configured. Add `services` to vercel.json.',
        },
      ]);
    });

    it('should return no services for root-only project without vercel.json', async () => {
      const fs = new VirtualFilesystem({
        'package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
      });

      const result = await detectServices({ fs });

      expect(result.source).toBe('auto-detected');
      expect(result.services).toHaveLength(0);
      expect(result.errors).toEqual([
        {
          code: 'NO_SERVICES_CONFIGURED',
          message: 'No services configured. Add `services` to vercel.json.',
        },
      ]);
    });

    it('should auto-detect as V2 services with inferred config', async () => {
      const fs = new VirtualFilesystem({
        'package.json': JSON.stringify({
          dependencies: {
            next: '14.0.0',
          },
        }),
        'backend/pyproject.toml': '[project]\ndependencies = ["fastapi"]',
        'backend/main.py': 'from fastapi import FastAPI\napp = FastAPI()',
      });

      const result = await detectServices({ fs });

      expect(result.errors).toEqual([]);
      expect(result.source).toBe('auto-detected');
      expect(result.services).toHaveLength(2);
      expect(result.inferred).not.toBeNull();
      expect(result.inferred!.services).toHaveLength(2);
      const backend = result.inferred!.services.find(
        service => service.name === 'backend'
      );
      expect(backend).toBeDefined();
      expect(backend?.schema).toBe('experimentalServicesV2');
      expect(backend).toHaveProperty('root', 'backend');

      // V2 auto-detect generates top-level service rewrites from mountPath.
      // Next.js is a BFF framework, so backend gets /api/backend prefix.
      expect(result.rewrites).toHaveLength(2);
      // Longest mountPath first (backend before root catch-all)
      expect(result.rewrites[0]).toMatchObject({
        source: '/api/backend(/.*)?',
        destination: { type: 'service', service: 'backend' },
      });
      expect(result.rewrites[1]).toMatchObject({
        source: '/(.*)',
        destination: { type: 'service', service: 'frontend' },
      });
    });
  });
});

describe('Rust backends', () => {
  // No HTTP-library dependency: the generic `rust` preset is what a standalone
  // Rust server matches, whatever it is built on.
  const CARGO_TOML = '[package]\nname = "api"\nversion = "0.1.0"\n';

  it('should detect Next.js at root and Rust in backend/', async () => {
    const fs = new VirtualFilesystem({
      'package.json': JSON.stringify({ dependencies: { next: '14.0.0' } }),
      'backend/Cargo.toml': CARGO_TOML,
      'backend/src/main.rs': 'fn main() {}',
    });

    const result = await autoDetectServices({ fs });

    expect(result.errors).toEqual([]);
    expect(result.services).not.toBeNull();
    expect(result.services!.backend).toMatchObject({
      root: 'backend',
      framework: 'rust',
    });
  });

  it('treats a Rust service as a runtime service, so detectEntrypoint runs', async () => {
    const fs = new VirtualFilesystem({
      'frontend/package.json': JSON.stringify({
        dependencies: { next: '14.0.0' },
      }),
      'backend/Cargo.toml': CARGO_TOML,
      'backend/src/main.rs': 'fn main() {}',
    });

    const detectEntrypoint: DetectEntrypointFn = async ({
      workPath,
      framework,
    }) => {
      expect(workPath).toBe('backend');
      expect(framework).toBe('rust');
      return { kind: 'file', entrypoint: 'src/main.rs' };
    };

    const result = await autoDetectServices({ fs, detectEntrypoint });

    expect(result.errors).toEqual([]);
    expect(result.services!.backend).toEqual({
      root: 'backend',
      framework: 'rust',
      entrypoint: 'src/main.rs',
      mountPath: '/api/backend',
    });
  });
});

describe('autoDetectServices with detectEntrypoint callback', () => {
  it('emits root + entrypoint for runtime services and root-only for frontend services', async () => {
    const fs = new VirtualFilesystem({
      'frontend/package.json': JSON.stringify({
        dependencies: { next: '14.0.0' },
      }),
      'backend/pyproject.toml': '[project]\ndependencies = ["fastapi"]',
      'backend/main.py': 'from fastapi import FastAPI\napp = FastAPI()',
    });

    const detectEntrypoint: DetectEntrypointFn = async ({
      workPath,
      framework,
    }) => {
      // Mock the per-runtime helper: assert the auto-detect plumbing
      // forwards both the directory and the framework slug, and respond
      // with a Python-style module:attr reference.
      expect(workPath).toBe('backend');
      expect(framework).toBe('fastapi');
      return { kind: 'py-module:attr', entrypoint: 'main:app' };
    };

    const result = await autoDetectServices({ fs, detectEntrypoint });

    expect(result.errors).toEqual([]);
    expect(result.services).not.toBeNull();
    expect(result.services!.frontend).toEqual({
      root: 'frontend',
      framework: 'nextjs',
      mountPath: '/',
    });
    expect(result.services!.frontend!.entrypoint).toBeUndefined();
    expect(result.services!.backend).toEqual({
      root: 'backend',
      framework: 'fastapi',
      entrypoint: 'main:app',
      mountPath: '/api/backend',
    });
  });

  it('emits root only (no entrypoint) when the callback returns null for a runtime service', async () => {
    const fs = new VirtualFilesystem({
      'frontend/package.json': JSON.stringify({
        dependencies: { next: '14.0.0' },
      }),
      'backend/pyproject.toml': '[project]\ndependencies = ["fastapi"]',
      // No main.py — the callback below returns null, mimicking a
      // detector that couldn't find a concrete entrypoint. The framework
      // hook resolves the actual file at build time.
    });

    const detectEntrypoint: DetectEntrypointFn = async () => null;

    const result = await autoDetectServices({ fs, detectEntrypoint });

    expect(result.errors).toEqual([]);
    expect(result.services!.backend).toEqual({
      root: 'backend',
      framework: 'fastapi',
      mountPath: '/api/backend',
    });
    expect(result.services!.backend!.entrypoint).toBeUndefined();
  });

  it('does not invoke the callback for frontend-only services', async () => {
    const fs = new VirtualFilesystem({
      'frontend/package.json': JSON.stringify({
        dependencies: { next: '14.0.0' },
      }),
      'backend/pyproject.toml': '[project]\ndependencies = ["fastapi"]',
      'backend/main.py': 'from fastapi import FastAPI\napp = FastAPI()',
    });

    const calls: Array<{ workPath: string; framework?: string }> = [];
    const detectEntrypoint: DetectEntrypointFn = async opts => {
      calls.push(opts);
      return { kind: 'py-module:attr', entrypoint: 'main:app' };
    };

    await autoDetectServices({ fs, detectEntrypoint });

    expect(calls).toEqual([{ workPath: 'backend', framework: 'fastapi' }]);
  });
});
