import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { readText } from '../../../src/link.ts';
import { type ProjectLinkFile, readLink } from '../../../src/project-link.ts';

// Setup for the link tests. The helpers the callers' tests share live in
// src/link.ts; they are re-exported here for the link folder.
export {
  type ActionRequired,
  parseActionRequired,
  projectDir,
  projectRequests,
  readText,
} from '../../../src/link.ts';

/** `.env.local` as written by the OIDC refresh after a link. */
export const OIDC_ONLY_ENV_LOCAL =
  /^# Created by Vercel CLI\nVERCEL_OIDC_TOKEN="[^"\n]+"\n$/;

/** The files a successful link leaves in a fresh directory. */
export const LINKED_FILES = [
  '.env.local',
  '.gitignore',
  '.vercel/README.txt',
  '.vercel/project.json',
];

/**
 * Assert the local state of a successful link: exactly the linked files
 * (plus `extraFiles` the test created), the parsed link file, `.gitignore`
 * with `.vercel` and `.env*` once, and `.env.local` holding only the OIDC
 * token (or `envLocal`).
 */
export function expectLinked(
  cwd: string,
  link: Required<ProjectLinkFile>,
  opts: { extraFiles?: string[]; envLocal?: RegExp } = {}
): void {
  expect(listFiles(cwd)).toEqual(
    [...LINKED_FILES, ...(opts.extraFiles ?? [])].sort()
  );
  expect(readLink(cwd)).toEqual(link);
  expect(readText(cwd, '.gitignore')).toBe('.vercel\n.env*\n');
  expect(readText(cwd, '.env.local')).toMatch(
    opts.envLocal ?? OIDC_ONLY_ENV_LOCAL
  );
}

/**
 * A Git checkout at `<parent>/<name>` whose `origin` is `remoteUrl`, with an
 * empty `subdir` to run `vercel link` in. Only `.git/config` is written, so
 * `git` doesn't recognize the checkout: `git rev-parse` fails, and `link`
 * falls back to finding the repository root by its `.git` directory and
 * reading the remotes from `.git/config` there (`findRepoRoot` and
 * `searchProjectsByRepoRoot` in src/util/). The Git-connect step (`resolveGitConnectIntent`)
 * has no such fallback for a subdirectory, so it doesn't see the repository
 * from `subdir`. The `git rev-parse` path is covered by
 * test/unit/util/git-helpers.test.ts.
 */
export function gitCheckout(
  parent: string,
  name: string,
  remoteUrl: string,
  subdir: string
): { root: string; dir: string } {
  const root = join(parent, name);
  mkdirSync(join(root, '.git'), { recursive: true });
  writeFileSync(
    join(root, '.git/config'),
    `[remote "origin"]\n\turl = ${remoteUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
  );
  const dir = join(root, subdir);
  mkdirSync(dir, { recursive: true });
  return { root, dir };
}
