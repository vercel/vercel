import chalk from 'chalk';
import output from '../../output-manager';

/**
 * A next step: its benefit, then the command to run. A `template` has a
 * placeholder to replace, so it stays foreground instead of taking the
 * color of a command that runs as written.
 */
export type NextStep = {
  label: string;
  command: string;
  argv?: string[];
  template?: boolean;
};

function styledCommand(step: NextStep): string {
  return step.template ? step.command : chalk.cyan(step.command);
}

/**
 * Next steps for stderr, after the result: one step as its label and
 * command, several as one `Next steps:` list. Removing the styling leaves
 * each command exactly as it runs.
 */
export function formatNextSteps(steps: NextStep[]): string {
  if (steps.length === 0) return '';
  if (steps.length === 1) {
    return `\n  ${steps[0].label}:\n    ${styledCommand(steps[0])}\n`;
  }
  const list = steps
    .map(step => `    ${step.label}:\n    ${styledCommand(step)}`)
    .join('\n\n');
  return `\n  ${chalk.bold('Next steps:')}\n${list}\n`;
}

export function printNextSteps(steps: NextStep[]): void {
  if (steps.length > 0) output.print(formatNextSteps(steps));
}
