import { describe, expect, test } from 'vitest';
import {
  NO_TESTSERVER_ERROR,
  requireTestserver,
} from './require-testserver.ts';

// A version 3 run payload: each resource under its key, as its definition's
// name and its section.
function runEnv(resources: object): Record<string, string> {
  return { STORM_RUN: JSON.stringify({ version: 3, resources }) };
}

function testserverPool(sandboxes: readonly { url: string }[]): object {
  return {
    testserverPool: { definition: 'testserverPool', payload: { sandboxes } },
  };
}

describe('requireTestserver', () => {
  test('passes a run that holds Testserver sandboxes', () => {
    expect(() =>
      requireTestserver(
        runEnv(testserverPool([{ url: 'https://sb.vercel.run' }]))
      )
    ).not.toThrow();
  });

  test('stops a run without a Testserver side', () => {
    expect(() => requireTestserver(runEnv({}))).toThrow(NO_TESTSERVER_ERROR);
  });

  test('stops a run whose Testserver pool lists no sandbox', () => {
    expect(() => requireTestserver(runEnv(testserverPool([])))).toThrow(
      NO_TESTSERVER_ERROR
    );
  });

  test('does nothing outside a storm run, where `vitest list` loads the config', () => {
    expect(() => requireTestserver({})).not.toThrow();
    expect(() => requireTestserver({ STORM_RUN: '' })).not.toThrow();
  });
});
