/**
 * Supported output formats for CLI commands.
 * Currently only 'json' is supported, but this is designed for future extensibility.
 */
export type OutputFormat = 'json';

export const OUTPUT_FORMATS: readonly OutputFormat[] = ['json'] as const;

/**
 * Parses and validates the output format string.
 * Returns the format if valid, throws an error if invalid.
 */
export function parseOutputFormat(value: string): OutputFormat {
  const normalized = value.toLowerCase();
  if (OUTPUT_FORMATS.includes(normalized as OutputFormat)) {
    return normalized as OutputFormat;
  }
  throw new Error(
    `Invalid output format: "${value}". Valid formats: ${OUTPUT_FORMATS.join(', ')}`
  );
}

/**
 * Determines the output format from parsed CLI flags.
 * Handles the documented --json flag and the supported --format compatibility
 * path.
 *
 * @param flags - Parsed CLI flags object
 * @returns The output format if specified, undefined for default human output
 */
export function getOutputFormat(flags: {
  '--format'?: string;
  '--json'?: boolean;
}): OutputFormat | undefined {
  const formatFlag = flags['--format'];
  const jsonFlag = flags['--json'];

  if (formatFlag) {
    return parseOutputFormat(formatFlag);
  }

  if (jsonFlag) {
    return 'json';
  }

  return undefined;
}

/**
 * Checks if output should be formatted as JSON.
 * Convenience method for the common case.
 */
export function isJsonOutput(flags: {
  '--format'?: string;
  '--json'?: boolean;
}): boolean {
  return getOutputFormat(flags) === 'json';
}

/**
 * Result type for validated output format check.
 */
export type OutputFormatResult =
  | { valid: true; jsonOutput: boolean }
  | { valid: false; error: string };

/**
 * Validates the output format flags and returns either a success result
 * with the jsonOutput boolean, or a failure result with an error message.
 *
 * Use this instead of isJsonOutput when you need proper error handling.
 */
export function validateJsonOutput(flags: {
  '--format'?: string;
  '--json'?: boolean;
}): OutputFormatResult {
  try {
    const jsonOutput = isJsonOutput(flags);
    return { valid: true, jsonOutput };
  } catch (err) {
    return { valid: false, error: (err as Error).message };
  }
}

/** True when stdout is expected to be machine-parsed (suppress human chrome). */
export function wantsMachineReadableOutput(
  subcommand: string | undefined,
  argv: readonly string[]
): boolean {
  if (argv.includes('--help') || argv.includes('-h')) {
    return false;
  }

  if (subcommand === 'api') {
    return true;
  }

  if (argv.includes('--json')) {
    return true;
  }

  for (const arg of argv) {
    if (arg.toLowerCase() === '--format=json') {
      return true;
    }
  }

  const formatIdx = argv.indexOf('--format');
  if (formatIdx !== -1 && argv[formatIdx + 1]?.toLowerCase() === 'json') {
    return true;
  }

  return false;
}

/**
 * The version banner is for an interactive run and for a CI log. A
 * non-interactive run reads stderr as text, so it gets no banner. The banner
 * is the answer of `vercel --version`, so that command always prints it.
 */
export function shouldPrintVersionBanner(
  subcommand: string | undefined,
  argv: readonly string[],
  {
    nonInteractive,
    versionOnly = false,
  }: {
    /** The resolved mode of the run (`resolveNonInteractive`). */
    nonInteractive: boolean;
    /** The run only prints the version: `vercel --version`. */
    versionOnly?: boolean;
  }
): boolean {
  if (wantsMachineReadableOutput(subcommand, argv)) {
    return false;
  }
  return versionOnly || !nonInteractive;
}

/**
 * The plugin hint line for Claude Code goes to stderr, so a `--json` run and
 * `vercel api` do not get it.
 */
export function shouldPrintClaudeCodeHint(
  subcommand: string | undefined,
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return (
    Boolean(env.CLAUDECODE) && !wantsMachineReadableOutput(subcommand, argv)
  );
}

/**
 * Spinner text is noise for an agent, which reads output as text. It is also
 * noise for a `--json` run: with no terminal on stderr the text prints as a
 * line, and `2>&1` puts that line in front of the JSON document. `vercel api`
 * keeps its spinner: a person also runs it at a terminal with no `--json`.
 */
export function shouldHideSpinners(
  argv: readonly string[],
  { isAgent }: { isAgent: boolean }
): boolean {
  return isAgent || wantsMachineReadableOutput(undefined, argv);
}
