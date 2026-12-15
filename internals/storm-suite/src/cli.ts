import type { ContainerProxy } from '#storm/testserver-sdk';
import {
  type VercelCli,
  vercelCli,
  writeGlobalConfig,
} from '#storm/testserver/vercel-cli';
import { resolveCliCommand } from './cli-binary.ts';

/** What `startCli` needs from the test. */
export interface StartCliOptions {
  /** The test's own directory, the driver's `HOME`. */
  readonly home: string;
  readonly proxy: ContainerProxy;
  /** The test's signal; aborting it kills what's still running. */
  readonly signal: AbortSignal;
}

/** The test hooks `startCli` registers on. */
export interface StartCliHooks {
  /** Runs after the test, pass or fail. */
  readonly onCleanup: (fn: () => Promise<void>) => void;
  readonly onTestFailed: (fn: () => Promise<void>) => void;
}

/**
 * storm's Vercel CLI driver for one test, running the lane's `vercel`
 * (`cli-binary.ts`) through `proxy`. It's closed after the test, and prints
 * its invocations when the test fails.
 *
 * Its `config.json` starts with `usedBefore: true`. With no `config.json`, the
 * CLI creates one with `usedBefore: false` and treats the user as new. A
 * `terminal: true` run has no `CI`, so the CLI would then offer the Vercel
 * plugin after a successful command (`plugin-offer.ts`) and wait up to 30s for
 * an answer. A `config.json` without the key also counts as used, so a test
 * can replace the file with `writeGlobalConfig`.
 */
export async function startCli(
  options: StartCliOptions,
  hooks: StartCliHooks
): Promise<VercelCli> {
  const cli = await vercelCli({
    home: options.home,
    proxy: options.proxy,
    signal: options.signal,
    command: resolveCliCommand(),
  });
  await writeGlobalConfig(cli.globalConfigDir, { usedBefore: true });
  hooks.onCleanup(() => cli.close());
  // Kill what's still running first, so the report shows how it ended.
  hooks.onTestFailed(async () => {
    await cli.close();
    if (cli.invocations.length > 0) console.error(cli.failureReport());
  });
  return cli;
}
