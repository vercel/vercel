import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export interface LocalRemoteUrl {
  remote: string;
  /** A fetch URL (`url`) or a push URL (`pushurl`) of the remote. */
  url: string;
}

/**
 * Finds the config file of the Git repository that holds `cwd`, or null.
 *
 * A `.git` directory has the config. A `.git` file (a worktree or a
 * submodule) points to a Git directory, and a worktree shares the config of
 * its common directory. The search stops at the home directory, which can be
 * a repository for dotfiles.
 */
function findGitConfigPath(cwd: string): string | null {
  const home = homedir();
  let dir = resolve(cwd);
  // Bound the traversal to avoid pathological loops.
  for (let i = 0; i < 64; i++) {
    if (dir === home) {
      return null;
    }
    const dotGit = join(dir, '.git');
    const stat = statSync(dotGit, { throwIfNoEntry: false });
    if (stat?.isDirectory()) {
      return join(dotGit, 'config');
    }
    if (stat?.isFile()) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
      if (!pointer) {
        return null;
      }
      const gitDir = resolve(dir, pointer[1].trim());
      const commonDirFile = join(gitDir, 'commondir');
      const commonDir = existsSync(commonDirFile)
        ? resolve(gitDir, readFileSync(commonDirFile, 'utf8').trim())
        : gitDir;
      return join(commonDir, 'config');
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
  return null;
}

/** Reads a config value: removes quotes, or a comment after the value. */
function readValue(raw: string): string | null {
  const value = raw.trim();
  if (value.startsWith('"')) {
    // An escape in a quoted value is rare for a URL. Do not guess.
    return /^"[^"\\]*"$/.test(value) ? value.slice(1, -1) : null;
  }
  return value.split(/\s[#;]/)[0].trim() || null;
}

/**
 * Reads the URLs of the remotes of the Git repository that holds `cwd`, from
 * its config file. Returns an empty list when `cwd` is not in a repository,
 * and null when the file has a remote URL that this reader can't read.
 *
 * This does not run `git`. A repository can hold an executable named `git`,
 * and Windows starts an executable in the current directory before one on
 * `PATH`. A command that only reads must not run it.
 *
 * Thus `insteadOf` rewrites are not applied. A rewritten URL has a host
 * without a dot, which callers can treat as unreadable. A config file with
 * an `include` or `includeIf` section gives null: the included file can hold
 * more remotes.
 */
export function readLocalRemoteUrls(cwd: string): LocalRemoteUrl[] | null {
  const configPath = findGitConfigPath(cwd);
  if (!configPath || !existsSync(configPath)) {
    return [];
  }
  const urls: LocalRemoteUrl[] = [];
  let remote: string | null = null;
  for (const rawLine of readFileSync(configPath, 'utf8').split(/\r?\n/)) {
    let line = rawLine.trim();
    if (line.startsWith('[')) {
      // An included file can hold remotes that this reader does not see.
      if (/^\[include(?:if)?[\s\]]/i.test(line)) {
        return null;
      }
      // Git reads a section name without regard to letter case. The name
      // of the remote, in quotes, keeps its case.
      const header = /^\[remote "([^"\\]+)"\](.*)$/i.exec(line);
      remote = header ? header[1] : null;
      // A header line can also hold the first key.
      line = header ? header[2].trim() : '';
    }
    const entry = /^(?:url|pushurl)\s*=(.*)$/i.exec(line);
    if (!remote || !entry) {
      continue;
    }
    const url = readValue(entry[1]);
    if (!url) {
      return null;
    }
    urls.push({ remote, url });
  }
  return urls;
}
