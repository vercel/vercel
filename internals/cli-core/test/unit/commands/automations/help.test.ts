import { describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import {
  automationsCommand,
  plansSubcommand,
  runsSubcommand,
} from '../../../../src/commands/automations/command';
import { help, resolveHelpTarget } from '../../../../src/commands/help';
import { printGroupHelp } from '../../../../src/commands/print-command-help';
import { getRootHelpCommands } from '../../../../src/commands/root-help';
import { BETA_COMMANDS } from '../../../../src/util/beta-commands';
import { commandsStructs } from '../../../../src/commands';
import { client } from '../../../mocks/client';

describe('automations help and command metadata', () => {
  it('hides automations from root help and omits it from BETA_COMMANDS while hidden', () => {
    const rootRows = getRootHelpCommands(commandsStructs);
    expect(rootRows.some(row => row.names.includes('automations'))).toBe(false);
    expect(automationsCommand.hidden).toBe(true);
    expect(BETA_COMMANDS.has('automations')).toBe(false);
  });

  it('renders help for automations and every leaf subcommand', () => {
    const rootOut = stripAnsi(
      help(automationsCommand, { stream: { isTTY: false }, columns: 80 })
    );
    expect(rootOut).toContain('vercel automations');
    expect(rootOut).toContain('list');
    expect(rootOut).toContain('runs');
    expect(rootOut).toContain('plans');

    for (const sub of automationsCommand.subcommands) {
      const subOut = stripAnsi(
        help(sub, {
          stream: { isTTY: false },
          columns: 80,
          parent: automationsCommand,
        })
      );
      expect(subOut).toContain(`vercel automations ${sub.name}`);
    }
  });

  it('omits a singular `run` alias on `runs` so it never collides with `automations run`', () => {
    expect(runsSubcommand.aliases).toEqual([]);
    expect(
      resolveHelpTarget(automationsCommand, ['run', '--help']).command.name
    ).toBe('run');
    expect(
      resolveHelpTarget(automationsCommand, ['runs', '--help']).command.name
    ).toBe('runs');
    expect(
      resolveHelpTarget(automationsCommand, ['runs', 'ls', '--help']).command
        .name
    ).toBe('list');
  });

  it('resolves aliases for plans, list, and delete', () => {
    expect(
      resolveHelpTarget(automationsCommand, ['plan', 'list', '--help']).command
        .name
    ).toBe('list');
    expect(
      resolveHelpTarget(automationsCommand, ['plan', 'ls', '--help']).command
        .name
    ).toBe('list');
    expect(
      resolveHelpTarget(automationsCommand, ['rm', '--help']).command.name
    ).toBe('delete');
    expect(
      resolveHelpTarget(automationsCommand, ['del', '--help']).command.name
    ).toBe('delete');
    expect(plansSubcommand.aliases).toContain('plan');
  });

  it('prints group help via entry-point printGroupHelp for bare `automations plans`', () => {
    const code = printGroupHelp(client, 'automations', ['plans']);
    expect(code).toBe(0);
    expect(stripAnsi(client.stdout.getFullOutput())).toContain(
      'vercel automations plans'
    );
  });
});
