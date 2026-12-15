import { describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { aiGatewayCommand } from '../../../../src/commands/ai-gateway/command';
import { printCommandHelp } from '../../../../src/commands/print-command-help';

describe('ai-gateway routers without the routers flag', () => {
  it('leaves routers out of the command tree', () => {
    expect(
      aiGatewayCommand.subcommands.map(command => command.name)
    ).not.toContain('routers');
  });

  it.each([
    [['routers', '--help']],
    [['routers', 'auto', 'list', '--help']],
  ])('answers %j as an unknown command', path => {
    expect(printCommandHelp(client, 'ai-gateway', path)).toBe(2);

    expect(client.stdout.getFullOutput()).toBe('');
    expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(
      'Manage routers'
    );
  });
});
