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

/** True when argv requests non-interactive mode before `--`. */
export function argvRequestsNonInteractive(
  argv: readonly string[] | undefined
): boolean {
  if (!argv?.length) {
    return false;
  }
  let explicitFalse = false;
  let requested = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      break;
    }
    if (
      arg === '--non-interactive=false' ||
      arg === '--no-non-interactive' ||
      (arg === '--non-interactive' && argv[i + 1] === 'false')
    ) {
      explicitFalse = true;
    } else if (
      arg === '--non-interactive' ||
      arg.startsWith('--non-interactive=')
    ) {
      requested = true;
    }
  }
  return !explicitFalse && requested;
}

/** True when argv includes `--yes` or `-y` before `--`. */
export function argvHasYes(argv: readonly string[] | undefined): boolean {
  if (!argv?.length) {
    return false;
  }
  for (const arg of argv) {
    if (arg === '--') {
      break;
    }
    if (arg === '--yes' || arg === '-y') {
      return true;
    }
  }
  return false;
}
