import { describe, expect, it } from 'vitest';
import { type Command, help } from '../../../src/commands/help';
import { CONDITION_TYPES } from '../../../src/util/firewall/condition-types';
import { storageCommand } from '../../../src/commands/storage/command';
import { flagsCommand } from '../../../src/commands/flags/command';
import { firewallCommand } from '../../../src/commands/firewall/command';
import { setupCommand } from '../../../src/commands/setup/command';

// Command discovery belongs to rendered help, not a duplicated skill catalog.
for (const command of [
  storageCommand,
  flagsCommand,
  firewallCommand,
  setupCommand,
]) {
  describe(`${command.name} help discovery`, () => {
    const rendered = help(command, { stream: { isTTY: false }, columns: 120 });
    const publicSubcommands = command.subcommands.filter(
      subcommand => !('hidden' in subcommand && subcommand.hidden)
    );

    it.each(
      publicSubcommands.map(subcommand => [subcommand.name] as const)
    )('exposes the %s subcommand', name => {
      expect(rendered).toMatch(new RegExp(`\\b${name}\\b`));
    });
  });
}

describe('firewall help discovery of Priority commands', () => {
  const rendered = help(firewallCommand, {
    stream: { isTTY: false },
    columns: 120,
  });

  it.each([
    'project buy priority',
    'project cancel priority',
  ])('points to %s', command => {
    expect(rendered).toContain(command);
  });
});

describe('firewall rules help lists condition types', () => {
  const rules = firewallCommand.subcommands.find(c => c.name === 'rules');
  for (const name of ['add', 'update']) {
    const command = rules?.subcommands.find(c => c.name === name);
    const rendered = help(command as Command, {
      stream: { isTTY: false },
      columns: 120,
    });

    it.each(
      CONDITION_TYPES.map(t => [t.type] as const)
    )(`rules ${name} lists %s`, type => {
      expect(rendered).toMatch(new RegExp(`\\b${type}\\b`));
    });

    it(`rules ${name} marks Priority-only types`, () => {
      expect(rendered).toMatch(/bot_name\s+.*\(Priority projects only\)/);
    });
  }
});

describe('setup help discovery', () => {
  const rendered = help(setupCommand, {
    stream: { isTTY: false },
    columns: 120,
  });

  it.each(
    setupCommand.options
      .filter(option => !option.deprecated)
      .map(option => [option.name] as const)
  )('exposes the --%s option', name => {
    expect(rendered).toContain(`--${name}`);
  });

  // `--plugin` and `--gateway` still work but point to the step subcommands.
  it.each(
    setupCommand.options
      .filter(option => option.deprecated)
      .map(option => [option.name] as const)
  )('hides the deprecated --%s option', name => {
    expect(rendered).not.toContain(`--${name}`);
  });
});
