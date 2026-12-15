import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProxyRequestRecord } from '#storm/testserver-sdk';

// Setup shared by the tests of `vercel link` and of the commands that link
// through `ensureLink` (src/util/link/ensure-link.ts in packages/cli). Link
// matches a project by the directory's name, so tests create a directory
// named after the project.

/** Create `<parent>/<name>` with optional files, and return its path. */
export function projectDir(
  parent: string,
  name: string,
  files: Record<string, string> = {}
): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  for (const [file, contents] of Object.entries(files)) {
    writeFileSync(join(dir, file), contents);
  }
  return dir;
}

/** Read a file in `dir` as UTF-8. */
export function readText(dir: string, file: string): string {
  return readFileSync(join(dir, file), 'utf8');
}

/** Requests that read or write projects, such as `/v9/projects/:name`. */
export function projectRequests(
  requests: readonly ProxyRequestRecord[]
): string[] {
  return requests
    .filter(r => /\/projects(\/|$)/.test(r.path))
    .map(r => `${r.method} ${r.url}`);
}

/** The `--non-interactive` JSON payload on stdout. */
export interface ActionRequired {
  status: string;
  reason: string;
  message: string;
  choices: { id: string; name: string }[];
  next: { command: string }[];
}

export function parseActionRequired(stdout: string): ActionRequired {
  return JSON.parse(stdout) as ActionRequired;
}
