import { readFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEntrypointAndFormat } from './rolldown/resolve-format.js';

// This module is at the top of `src`, like `dist/index.mjs` that bundles it,
// so `templates` is one directory up from both.
const TEMPLATES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'templates'
);

/** The source of a file in `templates`. */
export function readTemplate(name: string): string {
  return readFileSync(join(TEMPLATES_DIR, name), 'utf-8');
}

/**
 * The module format and file extension of a shim that imports the bundled
 * `handler`.
 */
export async function resolveShimFormat(args: {
  handler: string;
  workPath: string;
}): Promise<{ format: 'esm' | 'cjs'; extension: string }> {
  const { format } = await resolveEntrypointAndFormat({
    entrypoint: args.handler,
    workPath: args.workPath,
    // Cron and schedule projects may have just an entrypoint and a
    // vercel.json, but no package.json. Node would treat that file as CJS
    // and we should too.
    defaultFormat: 'cjs',
  });
  const extension =
    extname(args.handler) || (format === 'esm' ? '.mjs' : '.cjs');
  return { format, extension };
}
