import { remoteText } from '../output/remote-text';
import type { PageIntegrityPathMatch, PageIntegrityPathPattern } from './types';

// The API's limits on `enabledForPaths`.
const MAX_PATHS = 100;
const MAX_PATH_LENGTH = 500;

const flagsByMatch: Record<PageIntegrityPathMatch, string> = {
  'path-to-regexp': '--path',
  equals: '--exact',
  regex: '--regex',
};

export interface PathFlags {
  '--path'?: string[];
  '--exact'?: string[];
  '--regex'?: string[];
}

/**
 * Turns `--path`, `--exact`, and `--regex` into the API's path list, in that
 * order. The API checks that patterns and regexes compile.
 */
export function parsePathFlags(
  flags: PathFlags
): { paths: PageIntegrityPathPattern[] } | { error: string } {
  const paths: PageIntegrityPathPattern[] = [];
  const seen = new Set<string>();
  for (const [match, flag] of Object.entries(flagsByMatch) as [
    PageIntegrityPathMatch,
    keyof PathFlags,
  ][]) {
    for (const raw of flags[flag] ?? []) {
      const value = raw.trim();
      if (!value) return { error: `${flag} can't be empty.` };
      if (match !== 'regex' && !value.startsWith('/')) {
        return {
          error: `${flag} must start with /. Got "${remoteText(value)}".`,
        };
      }
      if (value.length > MAX_PATH_LENGTH) {
        return {
          error: `${flag} can be at most ${MAX_PATH_LENGTH} characters.`,
        };
      }
      const key = `${match} ${value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      paths.push({ match, value });
    }
  }
  if (paths.length > MAX_PATHS) {
    return { error: `Page Integrity can monitor at most ${MAX_PATHS} paths.` };
  }
  return { paths };
}
