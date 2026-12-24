import { listFiles } from '../../../src/files.ts';
import type { InteractiveInvocation } from '../../../src/test.ts';

export { writeRepoJson } from '../build/setup.ts';

// Setup for the tests of `vercel dev`'s link paths (src/commands/dev/dev.ts).
// The folder holds only `index.html` and the project has `framework: null`,
// so dev serves the folder's static files: no Development Command, nothing
// to install. Dev runs until stopped, so the tests run it with `cli.interact`,
// fetch the page it serves, and end it with `stop()` inside the block.

/** The page every test folder serves. */
export const PAGE = '<h1>dev link</h1>\n';

/** The only file in a fresh project folder. */
export const INDEX_HTML = { 'index.html': PAGE };

/**
 * `framework: null` keeps dev on static files. Seed it with
 * `login({ project: { name, ...STATIC_PROJECT } })` or `seed.project`.
 */
export const STATIC_PROJECT = { framework: null } as const;

/**
 * Port 0 for the dev server and its local resource servers, so the OS picks
 * free ports. On the defaults (3000 and 4782 to 4784) a second dev in the
 * same container moves to the next port and prints a warning
 * (src/util/dev/resource-servers.ts).
 */
export const FREE_PORTS = [
  '--listen',
  '0',
  '--queue-port',
  '0',
  '--runtime-cache-port',
  '0',
  '--schedules-port',
  '0',
];

/**
 * Wait for `> Ready! Available at <url>` and return the URL. 30s covers the
 * first command in a cold container plus dev's link and env pull.
 */
export async function waitForReady(
  session: Pick<InteractiveInvocation, 'waitFor'>
): Promise<URL> {
  const line = await session.waitFor(/Available at \S+/, {
    timeoutMs: 30_000,
  });
  return new URL(line.slice('Available at '.length));
}

/** The body dev serves at `url`. */
export async function fetchPage(url: URL): Promise<string> {
  const res = await fetch(url);
  return res.text();
}

/**
 * Every file under `dir` except dev's own state in `.vercel/cache/` and
 * `.vercel/dev/`, whose names vary per run. Assert this with `toEqual`.
 */
export function filesBesideDevState(dir: string): string[] {
  return listFiles(dir).filter(f => !/(^|\/)\.vercel\/(cache|dev)\//.test(f));
}
