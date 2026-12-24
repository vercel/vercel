import chalk from 'chalk';
import output from '../../output-manager';

/**
 * Prints a `--prebuilt` `filePathMap` / `.vercelignore` collision warning
 * immediately to stderr so it is visible even if the deploy later fails.
 *
 * Records telemetry that this deploy would fail closed in an upcoming
 * release. Paths are never included.
 */
export function printPrebuiltFilePathMapIgnoreWarning(
  message: string,
  telemetry: { trackPrebuiltFilePathMapWouldFailClosed(): void }
) {
  telemetry.trackPrebuiltFilePathMapWouldFailClosed();
  printPrebuiltWarning(message);
}

/**
 * Prints a prebuilt warning that has a list of paths: `!` on the first line,
 * the other text below it at 2 columns. A list line keeps its own indent, and
 * an empty line stays empty. One `print` call for the block: with color off,
 * `print` removes the white space at the start of what it gets.
 */
export function printPrebuiltWarning(message: string) {
  const [first = '', ...rest] = message.split('\n');
  const lines = [
    `${chalk.yellow('!')} ${first}`,
    ...rest.map(line => (line && !/^\s/.test(line) ? `  ${line}` : line)),
  ];
  output.print(`${lines.join('\n')}\n`);
}
