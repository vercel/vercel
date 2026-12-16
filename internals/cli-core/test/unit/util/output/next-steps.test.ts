import chalk from 'chalk';
import stripAnsi from 'strip-ansi';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatNextSteps } from '../../../../src/util/output/next-steps';

const nextPage = { label: 'Next page', command: 'vercel kb --next 5' };
const search = {
  label: 'Search the docs',
  command: "vercel docs search 'AI agent'",
};
const template = {
  label: 'Search templates',
  command: 'vercel templates search <QUERY>',
  template: true,
};

describe('formatNextSteps', () => {
  const level = chalk.level;
  beforeEach(() => {
    chalk.level = 1;
  });
  afterEach(() => {
    chalk.level = level;
  });

  it('prints nothing without a step', () => {
    expect(formatNextSteps([])).toBe('');
  });

  it('prints one step as its label and command', () => {
    expect(stripAnsi(formatNextSteps([nextPage]))).toBe(
      '\n  Next page:\n    vercel kb --next 5\n'
    );
  });

  it('prints several steps as one list with no trailing padding', () => {
    const text = stripAnsi(formatNextSteps([nextPage, search, template]));
    expect(text).toBe(
      [
        '',
        '  Next steps:',
        '    Next page:',
        '    vercel kb --next 5',
        '',
        '    Search the docs:',
        "    vercel docs search 'AI agent'",
        '',
        '    Search templates:',
        '    vercel templates search <QUERY>',
        '',
      ].join('\n')
    );
    expect(text).not.toMatch(/[ \t]+$/m);
  });

  it('colors a whole concrete command and leaves a template foreground', () => {
    const text = formatNextSteps([search, template]);
    expect(text).toContain(chalk.cyan("vercel docs search 'AI agent'"));
    expect(text).toContain('\n    vercel templates search <QUERY>\n');
    expect(text).toContain(chalk.bold('Next steps:'));
    // Labels stay foreground.
    expect(text).toContain('\n    Search the docs:\n');
  });

  it('has no styling when color is off', () => {
    chalk.level = 0;
    const text = formatNextSteps([nextPage, search]);
    expect(text).toBe(stripAnsi(text));
  });
});
