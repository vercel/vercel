import { describe, expect, it } from 'vitest';
import { findBetaCommand } from '../../../src/commands/print-command-help';

describe('findBetaCommand', () => {
  it.each([
    [['crons', 'ls'], 'crons'],
    [['billing', 'budgets', 'alerts'], 'billing budgets'],
    [['billing', '--limit', '5', 'budgets', 'alerts'], 'billing budgets'],
    [['billing', 'budget', 'alerts'], 'billing budgets'],
    [['--scope', 'acme', 'billing', '--json', 'budgets'], 'billing budgets'],
    [
      ['integration', 'resource', 'token', 'my-db'],
      'integration resource token',
    ],
    [
      ['integration', 'resource', '--json', 'token', 'my-db'],
      'integration resource token',
    ],
    [['integration-resource', 'token', 'my-db'], 'integration resource token'],
    [['ir', 'token', 'my-db'], 'integration resource token'],
    [['integration', 'resource', 'connect', 'my-db'], undefined],
    [['integration', 'resource'], undefined],
    [['billing', 'usage'], undefined],
    [['billing'], undefined],
    [['deploy'], undefined],
    [[], undefined],
  ])('vercel %j is %s', (tokens, expected) => {
    expect(findBetaCommand(tokens)).toBe(expected);
  });
});
