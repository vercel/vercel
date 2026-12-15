import { writeGlobalConfig } from '#storm/testserver/vercel-cli';

// A saved login and team, as `vercel login` and `vercel switch` leave them.
// The fixture passes `--token`, and src/index.ts in packages/cli drops a saved
// `currentTeam` whenever `--token` is passed. So a run that reads the saved
// team runs with `SAVED_TEAM`: the token saved in `auth.json`, and no
// `--token` or `--scope`.

/**
 * Save `team` as the CLI's current team in `config.json`, as `vercel switch`
 * does. It replaces the file. A run reads it only with `SAVED_TEAM`. The id
 * need not name a real team: a stale id is how a test seeds a team the user
 * has left.
 */
export async function saveCurrentTeam(
  cli: { globalConfigDir: string },
  team: { id: string }
): Promise<void> {
  await writeGlobalConfig(cli.globalConfigDir, { currentTeam: team.id });
}

/** Run options that read the saved login and team: no `--token` or `--scope`. */
export const SAVED_TEAM = { auth: 'saved', scope: null } as const;

/**
 * The flags the fixture adds to a `SAVED_TEAM` run, as the CLI repeats them in
 * a suggested command: `--api` and `--global-config`.
 */
export function runFlags(
  cli: { globalConfigDir: string },
  proxy: { url: string }
): string {
  return `--api ${proxy.url} --global-config ${cli.globalConfigDir}`;
}
