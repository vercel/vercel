import { describe, expect, it } from 'vitest';
import { commands } from '@vercel/board/cli/commands';
import { boardCommand } from '../../../../src/commands/board/command';
import { help } from '../../../../src/commands/help';

/** A board command's help page, as this CLI prints it at 80 columns. */
function pageOf(name: string) {
  const command = boardCommand.subcommands.find(one => one.name === name);
  if (!command) throw new Error(`board has no ${name}`);
  return help(command, {
    parent: boardCommand,
    columns: 80,
    stream: { isTTY: false },
  });
}

describe('board help', () => {
  it("says what a command's filters do differently on some boards, after its options", () => {
    const noted = commands.filter(command => command.filtersNote);
    expect(noted.map(command => command.name)).toContain('read');

    for (const { name, filtersNote = '' } of noted) {
      const page = pageOf(name);
      const said = `${filtersNote.charAt(0).toUpperCase()}${filtersNote.slice(1)}.`;
      expect(page.replace(/\s+/g, ' ')).toContain(`Filters: ${said}`);
      expect(page.indexOf('Filters:')).toBeGreaterThan(
        page.indexOf('Options:')
      );
      expect(page.indexOf('Filters:')).toBeLessThan(
        page.indexOf('Global Options:')
      );
    }
  });

  it('adds no such section to a command whose filters board says nothing of', () => {
    expect(pageOf('post')).not.toContain('Filters:');
    expect(pageOf('wait')).not.toContain('Filters:');
  });
});
