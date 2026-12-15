import { describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import { help } from '../../../../src/commands/help';
// Registers every command's full path, so nested help reads `vercel ci env add`.
import '../../../../src/commands';
import {
  ciCommand,
  disableSubcommand,
  envAddSubcommand,
  envListSubcommand,
  envRemoveSubcommand,
  envSubcommand,
  envUpdateSubcommand,
} from '../../../../src/commands/ci/command';

describe('ci help', () => {
  it.each([40, 80, 120])('lists disable at %s columns', columns => {
    expect(
      stripAnsi(help(ciCommand, { stream: { isTTY: false }, columns }))
    ).toMatchSnapshot();
  });

  it.each([40, 80, 120])('documents disable at %s columns', columns => {
    expect(
      stripAnsi(
        help(disableSubcommand, {
          parent: ciCommand,
          stream: { isTTY: false },
          columns,
        })
      )
    ).toMatchSnapshot();
  });

  it('lists the env subcommands', () => {
    expect(
      stripAnsi(
        help(envSubcommand, {
          parent: ciCommand,
          stream: { isTTY: false },
          columns: 80,
        })
      )
    ).toMatchSnapshot();
  });

  it.each([
    envListSubcommand,
    envAddSubcommand,
    envUpdateSubcommand,
    envRemoveSubcommand,
  ])('documents env $name', command => {
    expect(
      stripAnsi(
        help(command, {
          parent: envSubcommand,
          stream: { isTTY: false },
          columns: 80,
        })
      )
    ).toMatchSnapshot();
  });
});
