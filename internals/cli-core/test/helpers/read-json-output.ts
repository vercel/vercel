import { expect } from 'vitest';
import type { MockClient } from '../mocks/client';

/** The `--json` result: one document on stdout, and nothing on stderr. */
export function readJsonResult(client: MockClient) {
  expect(client.stderr.getFullOutput()).toEqual('');
  return JSON.parse(client.stdout.getFullOutput());
}

/** The `--json` error: one line on stderr, and nothing on stdout. */
export function readJsonError(client: MockClient) {
  expect(client.stdout.getFullOutput()).toEqual('');
  const lines = client.stderr.getFullOutput().trim().split('\n');
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0]);
}
