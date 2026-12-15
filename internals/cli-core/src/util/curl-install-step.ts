import chalk from 'chalk';
import output from '../output-manager';
import type Client from './client';
import { isGuidanceEnabled } from './guidance/is-enabled';
import { getInstallRoot } from './native-install';
import { readActivePointer } from './native-install-layout';
import {
  CURL_INSTALL_COMMAND,
  isSupportedPlatform,
} from './native-self-update';
import { findTrustedExecutable } from './trusted-executable';

/** The programs that the curl install command starts. */
const CURL_INSTALL_PROGRAMS = ['curl', 'bash'];

/**
 * After the package manager installed a version of the CLI, recommend the
 * install that the Vercel installer makes. People and agents get the same
 * lines.
 *
 * No step when the command cannot work on this machine (the installer has no
 * build for it, or `curl` or `bash` is not on PATH, as on a stock Alpine
 * image), when the installer made a copy already, or when guidance is off. A
 * failure here never changes the result of the upgrade.
 */
export async function printCurlInstallStep(client: Client): Promise<void> {
  try {
    if (
      !isSupportedPlatform() ||
      !isGuidanceEnabled(client, undefined, true) ||
      (await readActivePointer(getInstallRoot()))
    ) {
      return;
    }
    for (const program of CURL_INSTALL_PROGRAMS) {
      if (!(await findTrustedExecutable(program, process.env))) {
        return;
      }
    }
  } catch {
    return;
  }
  output.print(
    `\n  We recommend the standalone Vercel CLI installer. It installs the latest version independently of your package manager and its release-age settings.\n    ${chalk.cyan(CURL_INSTALL_COMMAND)}\n`
  );
}
