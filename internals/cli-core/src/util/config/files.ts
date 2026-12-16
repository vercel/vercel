import { join, basename, dirname } from 'path';
import loadJSON from 'load-json-file';
import { accessSync, constants } from 'fs';
import * as config from '@vercel/cli-config';
import {
  persistCliAuthConfig,
  persistDpopCliAuthConfig,
  readCliAuthConfig,
  readDpopCredentials,
} from '@vercel/cli-auth/credentials-store.js';
import {
  errorToStringFriendly,
  isErrnoException,
  isError,
} from '@vercel/error-utils';
import { fileNameSymbol } from '@vercel/client/dist/types';
import getGlobalPathConfig from './global-path';
import getLocalPathConfig from './local-path';
import { NowError } from '../now-error';
import hp from '../humanize-path';
import highlight from '../output/highlight';
import type { VercelConfig } from '../dev/types';
import type { AuthConfig, GlobalConfig } from '@vercel-internals/types';
import { getDpopLoginMode, isDpopLoginEnabled } from '../dpop';
import { VERCEL_DIR as PROJECT_VERCEL_DIR } from '../projects/link';
import {
  VERCEL_CONFIG_EXTENSIONS,
  DEFAULT_VERCEL_CONFIG_FILENAME,
} from './constants';

import output from '../../output-manager';

// Resolved on first use rather than at import: the native build worker loads
// this module before the build's argv (and `--global-config`) is applied.
let globalDir: string | undefined;
const getVercelDir = () => (globalDir ??= getGlobalPathConfig());

// reads "global config" file atomically
export const readConfigFile = (): GlobalConfig => {
  return config.readGlobalConfigFile(getConfigFilePath());
};

/**
 * `setDpopLoginMark` saves the mark of a DPoP login apart from the rest of
 * the config. A run that started before the mark changed must not write its
 * own copy back, so the saved mark wins.
 */
function withSavedDpopLoginMark(stuff: GlobalConfig): GlobalConfig {
  let savedMark = false;
  try {
    savedMark = Boolean(
      config.readGlobalConfigFile(getConfigFilePath()).dpopLogin
    );
  } catch (err: unknown) {
    // Without a config file, this copy is the only one. A file that cannot
    // be read says nothing about the mark, so no mark is written.
    if (isErrnoException(err) && err.code === 'ENOENT') {
      return stuff;
    }
  }
  const next = { ...stuff };
  delete next.dpopLogin;
  return savedMark ? { ...next, dpopLogin: true } : next;
}

/**
 * Save or remove the mark that the login of this machine is a DPoP login
 * that the server asked for. Only the mark changes in the config file.
 * Throws when the mark cannot be saved.
 */
export function setDpopLoginMark(
  globalConfig: GlobalConfig,
  value: boolean
): void {
  if (value) {
    globalConfig.dpopLogin = true;
  } else {
    delete globalConfig.dpopLogin;
  }
  try {
    const path = getConfigFilePath();
    let saved: GlobalConfig;
    try {
      saved = { ...config.readGlobalConfigFile(path) };
    } catch (err: unknown) {
      if (!isErrnoException(err) || err.code !== 'ENOENT') {
        throw err;
      }
      saved = { ...globalConfig };
    }
    delete saved.dpopLogin;
    config.writeGlobalConfigFile(
      path,
      value ? { ...saved, dpopLogin: true } : saved
    );
  } catch (err: unknown) {
    if (value) {
      // Without the mark, the next run does not read the DPoP login.
      delete globalConfig.dpopLogin;
      throw notAbleToCreate(getConfigFilePath(), err);
    }
    output.debug('Could not remove the mark of the DPoP login.');
  }
}

/** Remove the DPoP login from its store. The login in auth.json stays. */
export function removeDpopLogin(): void {
  persistDpopCliAuthConfig(getVercelDir(), config.getDefaultAuthConfig());
}

// writes whatever's in `stuff` to "global config" file, atomically
export const writeToConfigFile = (stuff: GlobalConfig): void => {
  try {
    config.writeGlobalConfigFile(
      getConfigFilePath(),
      withSavedDpopLoginMark(stuff)
    );
  } catch (err: unknown) {
    if (isErrnoException(err)) {
      if (isErrnoException(err) && err.code === 'EPERM') {
        output.error(
          `Not able to create ${highlight(
            getConfigFilePath()
          )} (operation not permitted).`
        );
        process.exit(1);
      } else if (err.code === 'EBADF') {
        output.error(
          `Not able to create ${highlight(
            getConfigFilePath()
          )} (bad file descriptor).`
        );
        process.exit(1);
      }
    }

    throw err;
  }
};

/**
 * Whether a run without `__VERCEL_FF_DPOP` uses the DPoP login: the server
 * asked for one on this machine. A run without the variable and without the
 * mark never reads the DPoP login, so its file and keyring entry stay
 * untouched.
 */
export function usesServerAskedDpopLogin(globalConfig: GlobalConfig): boolean {
  return Boolean(globalConfig.dpopLogin) && getDpopLoginMode() === 'auto';
}

/** The DPoP login that the server asked for, when there is one. */
function readServerAskedDpopLogin(
  globalConfig: GlobalConfig
): AuthConfig | undefined {
  if (!usesServerAskedDpopLogin(globalConfig)) {
    return undefined;
  }
  const dpopLogin = readDpopCredentials(getVercelDir());
  return dpopLogin?.dpop ? dpopLogin : undefined;
}

export const readAuthConfigFile = (globalConfig: GlobalConfig): AuthConfig => {
  // With `__VERCEL_FF_DPOP=1` the DPoP login is used. A login made with the
  // variable never replaces the login in auth.json.
  if (isDpopLoginEnabled()) {
    const dpopLogin = readDpopCredentials(getVercelDir());
    return {
      ...config.getDefaultAuthConfig(),
      ...(dpopLogin?.dpop && dpopLogin),
    };
  }

  // A DPoP login that the server asked for is used before the login in
  // auth.json, which stays in place for the tools that read it.
  return {
    ...config.getDefaultAuthConfig(),
    ...(readServerAskedDpopLogin(globalConfig) ??
      readCliAuthConfig(getVercelDir())),
  };
};

/**
 * Saves the login where it came from: a DPoP login apart from auth.json.
 * With `__VERCEL_FF_DPOP=1` the login was read from the DPoP login, so it's
 * saved there even without a key, or emptying it would clear auth.json.
 * The same holds for a DPoP login that the server asked for. A normal login
 * that replaces such a login removes it, or the next run would still use it.
 */
export const persistAuthConfig = (
  authConfig: AuthConfig,
  globalConfig: GlobalConfig
) => {
  const toDpopStore = (login: AuthConfig) => {
    try {
      return persistDpopCliAuthConfig(getVercelDir(), login);
    } catch (err: unknown) {
      throw notAbleToCreate(getDpopAuthConfigFilePath(), err);
    }
  };
  if (isDpopLoginEnabled() || authConfig.dpop) {
    return toDpopStore(authConfig);
  }
  const replaced =
    !authConfig.skipWrite && readServerAskedDpopLogin(globalConfig);
  if (replaced && !config.authConfigHasUsableTokenData(authConfig)) {
    return toDpopStore(authConfig);
  }
  const previous = replaced ? readLegacyLoginToRestore() : undefined;
  let saved: ReturnType<typeof persistCliAuthConfig>;
  try {
    saved = persistCliAuthConfig(getVercelDir(), authConfig);
  } catch (err: unknown) {
    throw notAbleToCreate(getAuthConfigFilePath(), err);
  }
  if (replaced) {
    try {
      toDpopStore(config.getDefaultAuthConfig());
    } catch (err: unknown) {
      // The next run still uses the DPoP login. The login in auth.json is
      // put back, or the tools that read it would use the new login.
      if (previous) {
        try {
          persistCliAuthConfig(getVercelDir(), previous);
        } catch {
          output.debug('Could not put the login in auth.json back.');
        }
      }
      throw err;
    }
  }
  return saved;
};

/**
 * The login in auth.json, to put back when a save stops halfway. An empty
 * login when there is none, and `undefined` when it can't be read.
 */
function readLegacyLoginToRestore(): AuthConfig | undefined {
  try {
    return readCliAuthConfig(getVercelDir());
  } catch (err: unknown) {
    return isErrnoException(err) && err.code === 'ENOENT'
      ? config.getDefaultAuthConfig()
      : undefined;
  }
}

export type SavedLogin =
  | { status: 'found'; authConfig: AuthConfig }
  | { status: 'missing' }
  | { status: 'unreadable' };

/**
 * Read the login that is saved now. Another process can change it after this
 * process starts: a second CLI command, or a library that uses the same login.
 *
 * A read error isn't returned: its message can quote the file, which holds
 * tokens.
 */
export const readSavedLogin = (globalConfig: GlobalConfig): SavedLogin => {
  try {
    const authConfig = readAuthConfigFile(globalConfig);
    return config.authConfigHasUsableTokenData(authConfig)
      ? { status: 'found', authConfig }
      : { status: 'missing' };
  } catch (error: unknown) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return { status: 'missing' };
    }
    return { status: 'unreadable' };
  }
};

/**
 * Read the login in the store that `persistAuthConfig` overwrites with
 * `authConfig`. A DPoP login overwrites the DPoP login, with or without the
 * mark of a login that the server asked for.
 */
export const readSavedLoginToReplace = (
  authConfig: AuthConfig,
  globalConfig: GlobalConfig
): SavedLogin => {
  if (!authConfig.dpop) {
    return readSavedLogin(globalConfig);
  }
  try {
    const dpopLogin = readDpopCredentials(getVercelDir());
    return dpopLogin?.dpop && config.authConfigHasUsableTokenData(dpopLogin)
      ? { status: 'found', authConfig: dpopLogin }
      : { status: 'missing' };
  } catch (error: unknown) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return { status: 'missing' };
    }
    return { status: 'unreadable' };
  }
};

/**
 * Reads every active legacy (non-DPoP) login from both the legacy OS keyring
 * entry and `auth.json`, regardless of `__VERCEL_FF_DPOP`, without migrating
 * credentials between stores. Deduplicates entries that share the same token.
 */
export function readLegacyAuthConfigs(): AuthConfig[] {
  const dir = getVercelDir();
  const candidates: AuthConfig[] = [];

  try {
    // Use `auto` so reading checks keyring first (without migrating) and falls
    // back to auth.json when keyring has no entry.
    const autoConfig = readCliAuthConfig(dir, {
      credStorage: 'auto',
    });
    if (config.authConfigHasUsableTokenData(autoConfig)) {
      candidates.push(autoConfig);
    }
  } catch {
    // Ignore unreadable keyring/file errors during best-effort inspection.
  }

  try {
    // Also read auth.json directly so a stale keyring entry cannot hide a
    // different active token stored in auth.json.
    const fileConfig = config.readAuthConfig(dir);
    if (config.authConfigHasUsableTokenData(fileConfig)) {
      candidates.push(fileConfig);
    }
  } catch {
    // Ignore missing or unreadable auth.json.
  }

  const seen = new Set<string>();
  const unique: AuthConfig[] = [];
  for (const entry of candidates) {
    const key = entry.refreshToken || entry.token;
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(entry);
  }
  return unique;
}

/**
 * Reads an active legacy (non-DPoP) login from `auth.json` or the legacy
 * keyring entry, regardless of `__VERCEL_FF_DPOP`. Returns `undefined` when
 * no usable legacy login exists or the store cannot be read.
 */
export function readLegacyAuthConfig(): AuthConfig | undefined {
  return readLegacyAuthConfigs()[0];
}

/**
 * Clears the legacy (non-DPoP) login in `auth.json` (and legacy keyring entry)
 * without touching `credentials.json`.
 */
export function clearLegacyAuthConfig(): void {
  persistCliAuthConfig(getVercelDir(), config.getDefaultAuthConfig());
}

/** The file that `persistAuthConfig` saves this login in. */
export function getSavedLoginFilePath(authConfig: AuthConfig): string {
  const isDpopLogin = isDpopLoginEnabled() || Boolean(authConfig.dpop);
  return isDpopLogin ? getDpopAuthConfigFilePath() : getAuthConfigFilePath();
}

/** The lock file for a refresh of the login that `persistAuthConfig` saves. */
export function getSavedLoginLockPath(authConfig: AuthConfig): string {
  return `${getSavedLoginFilePath(authConfig)}.lock`;
}

function notAbleToCreate(filePath: string, err: unknown): Error {
  const wrappedError = new Error(
    `Not able to create ${hp(filePath)} (${errorToStringFriendly(err)}).`
  );
  (wrappedError as Error & { cause?: unknown }).cause = err;
  return wrappedError;
}

export function getConfigFilePath() {
  return config.getConfigFilePath(getVercelDir());
}

export function getAuthConfigFilePath() {
  return config.getAuthConfigFilePath(getVercelDir());
}

export function getDpopAuthConfigFilePath() {
  return config.getDpopAuthConfigFilePath(getVercelDir());
}

export function readLocalConfig(
  prefix: string = process.cwd()
): VercelConfig | undefined {
  let config: VercelConfig | undefined = undefined;
  let target = '';

  try {
    target = getLocalPathConfig(prefix);
  } catch (err) {
    if (err instanceof NowError) {
      output.error(err.message);
      process.exit(1);
    } else {
      throw err;
    }
  }

  if (!target) {
    return;
  }

  try {
    accessSync(target, constants.F_OK);
    config = loadJSON.sync(target);
  } catch (err: unknown) {
    if (isErrnoException(err) && err.code === 'ENOENT') {
      // File doesn't exist, config remains undefined
    } else if (isError(err) && err.name === 'JSONError') {
      output.error(err.message);
      process.exit(1);
    } else if (isErrnoException(err)) {
      const code = err.code ? ` (${err.code})` : '';
      output.error(`Failed to read config file: ${target}${code}`);
      process.exit(1);
    } else {
      output.prettyError(err);
      process.exit(1);
    }
  }

  if (!config) {
    return;
  }

  // If reading from .vercel/vercel.json (compiled config), detect the source file
  const isCompiledConfig =
    basename(target) === 'vercel.json' &&
    basename(dirname(target)) === PROJECT_VERCEL_DIR;

  if (isCompiledConfig) {
    const workPath = dirname(dirname(target));
    let sourceFile: string | null = null;
    for (const ext of VERCEL_CONFIG_EXTENSIONS) {
      const configPath = join(workPath, `vercel.${ext}`);
      try {
        accessSync(configPath, constants.F_OK);
        sourceFile = basename(configPath);
        break;
      } catch {}
    }
    if (!sourceFile) {
      const tomlPath = join(workPath, 'vercel.toml');
      try {
        accessSync(tomlPath, constants.F_OK);
        sourceFile = 'vercel.toml';
      } catch {}
    }
    config[fileNameSymbol] = sourceFile || DEFAULT_VERCEL_CONFIG_FILENAME;
  } else {
    config[fileNameSymbol] = basename(target);
  }

  return config;
}
