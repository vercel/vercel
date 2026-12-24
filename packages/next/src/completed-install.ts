import { resolve } from 'node:path';

/**
 * `vc build` runs the project's install command before it compiles a
 * `vercel.ts` config file. It records the command and the directory in the
 * environment. Returns `true` when `vc build` already ran this command in
 * this directory, so that the builder does not run it a second time.
 */
export function installCommandAlreadyRan(
  installCommand: string,
  cwd: string
): boolean {
  const completedCommand = process.env.VERCEL_INSTALL_COMPLETED_COMMAND;
  const completedCwd = process.env.VERCEL_INSTALL_COMPLETED_COMMAND_CWD;
  return (
    process.env.VERCEL_INSTALL_COMPLETED === '1' &&
    completedCommand !== undefined &&
    completedCwd !== undefined &&
    completedCommand.trim() === installCommand.trim() &&
    resolve(completedCwd) === resolve(cwd)
  );
}
