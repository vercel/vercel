import { describe, expect, it } from 'vitest';
import { resolveNonInteractive } from '../../../src/util/agent/resolve-non-interactive';
import { parseArguments } from '../../../src/util/get-args';

// Reads `--non-interactive` as the entry points do, with the real parser.
function resolve(args: string[], { isAgent = false, stdinIsTTY = false } = {}) {
  const argv = ['node', 'vercel', ...args];
  const { flags } = parseArguments(
    argv,
    { '--non-interactive': Boolean },
    { permissive: true }
  );
  return resolveNonInteractive({
    argv,
    nonInteractiveFlag: flags['--non-interactive'] === true,
    isAgent,
    stdinIsTTY,
  });
}

const agent = { isAgent: true };
const agentAtTerminal = { isAgent: true, stdinIsTTY: true };
const personAtTerminal = { stdinIsTTY: true };

describe('resolveNonInteractive', () => {
  it('is interactive for a person, with or without a terminal on stdin', () => {
    expect(resolve(['list']).nonInteractive).toBe(false);
    expect(resolve(['list'], personAtTerminal).nonInteractive).toBe(false);
  });

  it('is non-interactive for an agent with no terminal on stdin', () => {
    expect(resolve(['list'], agent).nonInteractive).toBe(true);
  });

  it('is interactive for an agent with a terminal on stdin', () => {
    expect(resolve(['list'], agentAtTerminal).nonInteractive).toBe(false);
  });

  // The parser reads each value of a Boolean option as true.
  it.each([
    [['--non-interactive']],
    [['--non-interactive=true']],
    [['--non-interactive=1']],
    [['--non-interactive=0']],
    [['--non-interactive', '--non-interactive']],
  ])('is non-interactive with %j', options => {
    for (const run of [{}, personAtTerminal, agent, agentAtTerminal]) {
      expect(resolve(['list', ...options], run)).toEqual({
        nonInteractive: true,
        explicitNonInteractiveFalse: false,
      });
      expect(resolve([...options, 'list'], run).nonInteractive).toBe(true);
    }
  });

  it.each([
    [['--non-interactive=false']],
    [['--no-non-interactive']],
    [['--non-interactive', 'false']],
    [['--non-interactive', '--non-interactive=false']],
    [['--non-interactive=false', '--non-interactive']],
    [['--non-interactive', '--no-non-interactive']],
  ])('is interactive with %j, also for an agent', options => {
    for (const run of [{}, personAtTerminal, agent, agentAtTerminal]) {
      expect(resolve(['list', ...options], run)).toEqual({
        nonInteractive: false,
        explicitNonInteractiveFalse: true,
      });
    }
  });

  // Only the first `--non-interactive` is checked for a `false` after it.
  it('reads `false` only after the first --non-interactive', () => {
    expect(
      resolve(['list', '--non-interactive', '--non-interactive', 'false'])
    ).toEqual({ nonInteractive: true, explicitNonInteractiveFalse: false });
  });
});
