import { describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import { help, type Command } from '../../../../src/commands/help';
import { aiGatewayCommand } from '../../../../src/commands/ai-gateway/command';

describe('ai-gateway --help', () => {
  const text = stripAnsi(
    help(aiGatewayCommand, { stream: { isTTY: false }, columns: 80 })
  );
  const allCommands = text.slice(text.indexOf('All commands:'));

  it('lists every visible command, including leaf groups', () => {
    const expected = (
      aiGatewayCommand.subcommands as ReadonlyArray<Command>
    ).flatMap(group =>
      group.hidden
        ? []
        : group.subcommands
          ? group.subcommands
              .filter(command => !command.hidden)
              .map(command => `${group.name} ${command.name}`)
          : [group.name]
    );
    for (const path of expected) {
      expect(allCommands).toMatch(new RegExp(`^ {2}${path}(?:\\s|$)`, 'm'));
    }
    expect(allCommands).toMatch(/^ {2}setup\s+Connect local coding agents/m);
    expect(allCommands).toMatch(/^ {2}budgets inspect <scope> \[name\]\s/m);
    expect(allCommands).not.toContain('coding-agents');
    expect(allCommands).not.toContain('budgets defaults');
  });

  it('marks list as the default of the requests group', () => {
    const requests = (
      aiGatewayCommand.subcommands as ReadonlyArray<Command>
    ).find(group => group.name === 'requests')!;
    const groupHelp = stripAnsi(
      help(requests, {
        parent: aiGatewayCommand,
        stream: { isTTY: false },
        columns: 80,
      })
    );
    expect(groupHelp.replace(/\s+/g, ' ')).toContain(
      'list List the AI Gateway requests of the current team (default)'
    );
  });

  it('marks list as the default of the sessions group, under its notes', () => {
    const sessions = (
      aiGatewayCommand.subcommands as ReadonlyArray<Command>
    ).find(group => group.name === 'sessions')!;
    const options = { parent: aiGatewayCommand, stream: { isTTY: false } };
    const groupHelp = help(sessions, { ...options, columns: 80 });
    const text = stripAnsi(groupHelp).replace(/\s+/g, ' ');
    expect(text).toContain(
      'list List sessions by their last request, newest first (default)'
    );
    expect(text).toContain('The cursor keeps the filters and time range');
  });

  it('keeps the command table within 80 columns', () => {
    for (const line of allCommands.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(80);
    }
  });
});
