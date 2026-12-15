import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listFiles } from '../../../src/files.ts';

// Setup for the tests of `vercel build`'s link paths
// (src/commands/build/index.ts). They stop at link resolution, not at the
// build: the folder holds only `index.html` and the project has
// `framework: null`, so the build runs the CLI's in-process static builder
// (src/builders/static-builder.ts) without installing anything and finishes
// in milliseconds.

/** The only file in a fresh project folder. */
export const INDEX_HTML = { 'index.html': '<h1>build link</h1>\n' };

/**
 * `framework: null` keeps the pulled settings on the static builder. Seed it
 * with `login({ project: { name, ...STATIC_PROJECT } })` or `seed.project`.
 */
export const STATIC_PROJECT = { framework: null } as const;

/**
 * Every file under `dir` except the build output, which belongs to the
 * `build` family. Assert this with `toEqual`, as the link tests do, and
 * check the output with `builtIn`.
 */
export function filesBesideOutput(dir: string): string[] {
  return listFiles(dir).filter(f => !/(^|\/)\.vercel\/output\//.test(f));
}

/** Whether a build wrote its static output under `<dir>/.vercel/output`. */
export function builtIn(dir: string): boolean {
  return existsSync(join(dir, '.vercel', 'output', 'static', 'index.html'));
}

/** Write `<root>/.vercel/repo.json` listing one project in `directory`. */
export function writeRepoJson(
  root: string,
  project: { id: string; name: string; orgId: string; directory: string }
): void {
  mkdirSync(join(root, '.vercel'), { recursive: true });
  writeFileSync(
    join(root, '.vercel', 'repo.json'),
    JSON.stringify({
      remoteName: 'origin',
      projects: [
        {
          id: project.id,
          name: project.name,
          directory: project.directory,
          orgId: project.orgId,
        },
      ],
    })
  );
}
