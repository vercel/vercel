import { expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import { help, registerCommandPaths } from '../../../../src/commands/help';
import {
  templatesCommand,
  deployCommand,
} from '../../../../src/commands/templates/command';

it('advertises template subcommands and deployment flags in generated help', () => {
  registerCommandPaths([templatesCommand]);
  const family = help(templatesCommand, {
    columns: 100,
    stream: { isTTY: false },
  });
  expect(family).toContain('search');
  expect(family).toContain('inspect');
  expect(family).toContain('deploy');
  const deployment = help(deployCommand, {
    columns: 100,
    stream: { isTTY: false },
    parent: templatesCommand,
  });
  for (const flag of [
    '--repo',
    '--config',
    '--resume',
    '--public',
    '--prod',
    '--yes',
    '--json',
  ])
    expect(deployment).toContain(flag);
  expect(deployment).toContain('templates deploy');
  expect(stripAnsi(family)).toMatchSnapshot();
  expect(stripAnsi(deployment)).toMatchSnapshot();
});
