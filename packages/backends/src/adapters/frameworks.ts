import { introspection } from '../rolldown/introspection.js';
import { defineAdapter } from './node.js';

/**
 * NestJS conventionally uses `src/main.ts`, and its wrapper builder searches
 * `src/` first.
 */
export const nestjsAdapter = defineAdapter({
  slug: 'nestjs',
  name: 'nestjs',
  detect: { dependency: '@nestjs/core' },
  entrypoint: {
    filenames: [
      'src/main',
      'src/app',
      'src/index',
      'src/server',
      'main',
      'app',
      'index',
      'server',
    ],
  },
});

export const expressAdapter = defineAdapter({
  slug: 'express',
  name: 'express',
  detect: { dependency: 'express' },
  bundleImport: 'express',
});

export const honoAdapter = defineAdapter({
  slug: 'hono',
  name: 'hono',
  detect: { dependency: 'hono' },
  bundleImport: 'hono',
  introspect: introspection,
});

export const elysiaAdapter = defineAdapter({
  slug: 'elysia',
  name: 'elysia',
  detect: { dependency: 'elysia' },
  bundleImport: 'elysia',
});

export const fastifyAdapter = defineAdapter({
  slug: 'fastify',
  name: 'fastify',
  detect: { dependency: 'fastify' },
  bundleImport: 'fastify',
});

export const koaAdapter = defineAdapter({
  slug: 'koa',
  name: 'koa',
  detect: { dependency: 'koa' },
  bundleImport: 'koa',
});

export const h3Adapter = defineAdapter({
  slug: 'h3',
  name: 'h3',
  detect: { dependency: 'h3' },
  bundleImport: 'h3',
});
