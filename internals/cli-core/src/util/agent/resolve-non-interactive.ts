/**
 * Resolves the interaction mode of a run for the entry points
 * (`src/index.ts`, `src/internal-build.ts`). The client and the version
 * banner use the same result, so they cannot disagree.
 *
 * A run is non-interactive with `--non-interactive`, or when an agent runs it
 * with no terminal on stdin. An explicit false wins over the two.
 */
export function resolveNonInteractive({
  argv,
  nonInteractiveFlag,
  isAgent,
  stdinIsTTY,
}: {
  argv: readonly string[];
  /** `--non-interactive` in the parsed options. */
  nonInteractiveFlag: boolean;
  isAgent: boolean;
  stdinIsTTY: boolean;
}): { nonInteractive: boolean; explicitNonInteractiveFalse: boolean } {
  // The parser reads `--non-interactive=false` as `--non-interactive`, so
  // only argv shows the explicit false.
  const explicitNonInteractiveFalse =
    argv.includes('--non-interactive=false') ||
    argv.includes('--no-non-interactive') ||
    (argv.includes('--non-interactive') &&
      argv[argv.indexOf('--non-interactive') + 1] === 'false');
  const nonInteractive = explicitNonInteractiveFalse
    ? false
    : nonInteractiveFlag || (isAgent && !stdinIsTTY);
  return { nonInteractive, explicitNonInteractiveFalse };
}
