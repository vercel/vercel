import { readFile } from 'fs/promises';
import {
  compileVercelConfig,
  findSourceVercelConfigFile,
} from '../compile-vercel-config';
import type { PromptExperimentalServicesMigrationOptions } from './migrate-experimental-services';

/**
 * `promptExperimentalServicesMigration`, loading the migration code only for
 * configs that may hold `experimentalServices`. That code pulls in
 * `@vercel/fs-detectors` and config validation, which most commands never
 * need.
 */
export async function promptExperimentalServicesMigration(
  options: PromptExperimentalServicesMigrationOptions
): Promise<boolean> {
  if (!(await mayHaveLegacyServicesConfig(options))) {
    return false;
  }
  const migration = await import('./migrate-experimental-services');
  return migration.promptExperimentalServicesMigration(options);
}

/**
 * False only when the full check would find no legacy services config. A
 * config that needs compiling (`vercel.ts`, `vercel.toml`), or one that can't
 * be read here, goes to the full check, so nothing runs twice and its errors
 * are handled as before.
 */
async function mayHaveLegacyServicesConfig({
  cwd,
  allowConfigExecution = true,
}: PromptExperimentalServicesMigrationOptions): Promise<boolean> {
  try {
    if (!allowConfigExecution || (await findSourceVercelConfigFile(cwd))) {
      return true;
    }
    // Without a source config this only finds `vercel.json` or an already
    // compiled config; nothing is executed.
    const { configPath } = await compileVercelConfig(cwd);
    if (!configPath) {
      return false;
    }
    // Matches `experimentalServices` and `experimentalServicesV2`.
    return (await readFile(configPath, 'utf8')).includes(
      'experimentalServices'
    );
  } catch {
    return true;
  }
}
