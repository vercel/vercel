// The Zod-free `./paths` entry in @vercel/cli-config's `exports` map, which
// this package's module resolution doesn't read. src/launcher-paths.ts
// re-exports it, and esbuild (which does read `exports`) bundles it.
declare module '@vercel/cli-config/paths' {
  export * from '@vercel/cli-config/dist/paths';
}
