import { CantParseJSONFile } from '../errors-ts';
import readJSONFile from '../read-json-file';
import type { VercelConfig } from '../dev/types';
import getLocalConfigPath, { localConfigFlagPath } from './local-path';
import {
  compileVercelConfig,
  findSourceVercelConfigFile,
} from '../compile-vercel-config';

export interface ReadConfigOptions {
  /** When false, a JS/TS config is read as data and never imported. */
  allowConfigExecution?: boolean;
}

export default async function readConfig(
  dir: string,
  { allowConfigExecution = true }: ReadConfigOptions = {}
) {
  let pkgFilePath: string;

  try {
    // --local-config names the file outright, over a compiled vercel.ts.
    const localConfigPath = localConfigFlagPath();
    if (localConfigPath) {
      pkgFilePath = localConfigPath;
    } else if (allowConfigExecution) {
      const compileResult = await compileVercelConfig(dir);
      pkgFilePath = compileResult.configPath || getLocalConfigPath(dir);
    } else {
      const sourceFile = await findSourceVercelConfigFile(dir);
      if (sourceFile && sourceFile !== 'vercel.toml') {
        // Data only: never import repo code, reuse the compiled config instead.
        pkgFilePath = getLocalConfigPath(dir);
      } else {
        const compileResult = await compileVercelConfig(dir);
        pkgFilePath = compileResult.configPath || getLocalConfigPath(dir);
      }
    }
  } catch (err) {
    if (err instanceof Error) {
      return err as any;
    }
    throw err;
  }

  const result = await readJSONFile<VercelConfig>(pkgFilePath);

  if (result instanceof CantParseJSONFile) {
    return result;
  }

  if (result) {
    return result;
  }

  return null;
}
