// Commands marked as beta in the version banner and in help.
export const BETA_COMMANDS: ReadonlySet<string> = new Set([
  'billing budgets',
  'crons',
  'daemons',
  'flags cleanup',
  'flags stale',
  'integration resource token',
  'kms',
  'schedules',
]);
