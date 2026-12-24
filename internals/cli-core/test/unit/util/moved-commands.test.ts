import { describe, expect, it } from 'vitest';
import { rewriteMovedCommand } from '../../../src/util/moved-commands';

describe('rewriteMovedCommand', () => {
  it.each([
    [
      ['usage', '--since', '7d'],
      ['billing', 'usage', '--since', '7d'],
    ],
    [
      ['--scope', 'acme', 'usage', '--json'],
      ['--scope', 'acme', 'billing', 'usage', '--json'],
    ],
    [
      ['--scope', 'usage', 'usage'],
      ['--scope', 'usage', 'billing', 'usage'],
    ],
    [
      ['usage', 'usage'],
      ['billing', 'usage', 'usage'],
    ],
  ])('rewrites vercel %j', (args, expected) => {
    const argv = ['node', 'vercel', ...args];
    expect(rewriteMovedCommand(argv)).toEqual({
      from: 'usage',
      to: 'billing usage',
    });
    expect(argv.slice(2)).toEqual(expected);
  });

  it.each([
    [['budget', 'ls'], 'budget', ['billing', 'budgets', 'ls']],
    [
      ['budgets', 'update', '--pause'],
      'budgets update',
      ['billing', 'budgets', 'set', '--pause'],
    ],
    [
      ['--scope', 'acme', 'budget', '--json', 'disable'],
      'budget disable',
      ['--scope', 'acme', 'billing', 'budgets', 'remove', '--json'],
    ],
    [
      ['budgets', 'budgets', 'update'],
      'budgets',
      ['billing', 'budgets', 'budgets', 'update'],
    ],
    [
      ['budgets', 'constructor'],
      'budgets',
      ['billing', 'budgets', 'constructor'],
    ],
  ])('rewrites vercel %j as %s', (args, from, expected) => {
    const argv = ['node', 'vercel', ...args];
    expect(rewriteMovedCommand(argv)?.from).toBe(from);
    expect(argv.slice(2)).toEqual(expected);
  });

  it.each([
    [['billing', 'usage']],
    [['help', 'usage']],
    [['hasOwnProperty']],
    [['toString', 'usage']],
    [['--scope', 'usage', 'deploy']],
    [[]],
  ])('leaves vercel %j alone', args => {
    const argv = ['node', 'vercel', ...args];
    expect(rewriteMovedCommand(argv)).toBeUndefined();
    expect(argv.slice(2)).toEqual(args);
  });
});
