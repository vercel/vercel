import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { DPOP_CREDENTIALS_FILE } from '../../../src/dpop-login.ts';

// Checks for the DPoP login tests in dpop.test.ts and dpop-bound-token.test.ts
// (RFC 9449 sender-constrained tokens). A test logs in with `login.dpop(...)`,
// which saves the DPoP login; src/dpop-login.ts says how, and why no test
// refreshes it, logs in or logs out. These checks never print a token, a key
// or `credentials.json`.

/** The raw text of `credentials.json`, for checking that a run left it alone. */
export function readDpopLoginText(cli: { globalConfigDir: string }): string {
  return readFileSync(join(cli.globalConfigDir, DPOP_CREDENTIALS_FILE), 'utf8');
}

/**
 * Check that a run left `credentials.json` as `before`, without printing it.
 * A failed `toBe` or `toEqual` on the raw text prints both values, and
 * Vitest's output goes to the CI job log and PR annotations.
 */
export function expectDpopLoginUnchanged(
  cli: { globalConfigDir: string },
  before: string
): void {
  expect(
    readDpopLoginText(cli) === before,
    'the run changed credentials.json'
  ).toBe(true);
}
