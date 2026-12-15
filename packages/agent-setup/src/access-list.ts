import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';

/**
 * A replacement written beside a file and renamed over it takes its directory's inheritable ACL entries (macOS)
 * or default ACL (Linux), not the file's own. On macOS an inherited `allow read` grants reading whatever the
 * mode bits say; on Linux a named entry turns on once `chmod` gives the mask the group's bits. Either can open a
 * credential file to someone the original kept out. Node has no ACL API, so the system's tools copy the list.
 */

/** A command's result; `missing` when the program isn't on this system. */
async function run(
  command: string,
  args: string[],
  input?: string
): Promise<{ code: number; stdout: string; missing?: boolean }> {
  return new Promise((resolve, reject) => {
    // Standard input only for a command that reads it: one that exits without reading would close the
    // pipe under the write. Its exit code says whether it worked, so a closed pipe is no error here.
    const child = spawn(command, args, {
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
    });
    let stdout = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      stdout += chunk;
    });
    child.on('error', error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        resolve({ code: -1, stdout: '', missing: true });
      } else reject(error);
    });
    child.on('close', code => resolve({ code: code ?? -1, stdout }));
    if (child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(input);
    }
  });
}

class AccessListError extends Error {
  constructor(tools = false) {
    // Never the file's entries: they name the people who can read it.
    super(
      tools
        ? 'The file or its folder has an access list, and without the acl tools (getfacl, setfacl) the replaced file could not be given the right one, so it was not written.'
        : 'Could not give the replaced file the right access list, so it was not written.'
    );
    this.name = 'AccessListError';
  }
}

/** GNU `ls` marks a file with an ACL (a folder's default ACL included) with a `+` after its mode. */
/**
 * Whether `ls --version` says it's GNU coreutils' `ls`, which marks a file with an ACL by a `+` after its mode. Others
 * may not (BusyBox's never does), so their silence says nothing about an ACL.
 */
export function lsMarksAcl(version: string): boolean {
  return /\bGNU coreutils\b/.test(version);
}

let gnuLs: Promise<boolean> | undefined;

async function hasLinuxAcl(path: string): Promise<boolean> {
  // Without the acl tools, `ls -l` is the only way to see an ACL, and only GNU's shows one: with another, refuse.
  gnuLs ??= run('ls', ['--version']).then(
    result => result.code === 0 && lsMarksAcl(result.stdout)
  );
  if (!(await gnuLs)) throw new AccessListError(true);
  const listed = await run('ls', ['-ld', '--', path]);
  if (listed.code !== 0) throw new AccessListError(true);
  return /^\S{10}\+/.test(listed.stdout);
}

/**
 * The original's ACL entries as `chmod -E` takes them, from `ls -led`: one per line after the file's own, with
 * its index taken off. `inherited` marks an entry the file got from its directory; `chmod -E` won't take the
 * word, so the entry is kept as the file's own, which grants the same.
 */
export function macAclEntries(listing: string): string[] {
  return listing
    .split('\n')
    .slice(1)
    .map(line => /^\s*\d+:\s+(.+?)\s*$/.exec(line)?.[1])
    .filter((entry): entry is string => entry !== undefined)
    .map(entry => entry.replace(/ inherited (allow|deny) /, ' $1 '));
}

/** The original's named entries from `getfacl`, as `setfacl -M -` takes them: users, groups, and the mask. */
export function linuxAclEntries(listing: string): string[] {
  return listing
    .split('\n')
    .map(line => line.replace(/\s*#.*$/, '').trim())
    .filter(
      line =>
        /^(user|group):[^:]+:[rwx-]{3}$/.test(line) ||
        /^mask::[rwx-]{3}$/.test(line)
    );
}

/** The owning group's own entry (`group::`), which a file with named entries keeps apart from its mask. */
export function linuxGroupEntry(listing: string): string | undefined {
  return listing
    .split('\n')
    .map(line => line.replace(/\s*#.*$/, '').trim())
    .find(line => /^group::[rwx-]{3}$/.test(line));
}

/**
 * Gives `replacement`, before it is renamed over `original`, the ACL it should have: none when `mode` is
 * owner-only (a file made private for the credentials now in it must not stay readable through a grant of
 * the old file's, or its folder's), and otherwise exactly the original's, never its directory's. With no
 * `original` (a new file), an owner-only one gets none and any other keeps its folder's, as a new file does.
 * Throws, with nothing said of the entries, when that can't be done: the replacement is then never renamed.
 * On Linux without the acl tools that is when the file or its folder has an ACL at all; with neither, there
 * is nothing to carry.
 */
export async function keepAccessList(
  original: string | null,
  replacement: string,
  mode: number
): Promise<void> {
  const ownerOnly = (mode & 0o077) === 0;
  if (original === null) {
    if (!ownerOnly) return;
    if (process.platform === 'darwin') {
      const cleared = await run('/bin/chmod', ['-N', replacement]);
      if (cleared.code !== 0) throw new AccessListError();
      return;
    }
    if (process.platform !== 'linux') return;
    return ownerOnlyOnLinux(replacement, mode);
  }
  if (process.platform === 'darwin') {
    let entries: string[] = [];
    if (!ownerOnly) {
      const listing = await run('/bin/ls', ['-led', '--', original]);
      if (listing.code !== 0) throw new AccessListError();
      entries = macAclEntries(listing.stdout);
    }
    const set = entries.length
      ? await run('/bin/chmod', ['-E', replacement], `${entries.join('\n')}\n`)
      : await run('/bin/chmod', ['-N', replacement]);
    if (set.code !== 0) throw new AccessListError();
    return;
  }
  if (process.platform !== 'linux') return;
  if (ownerOnly) return ownerOnlyOnLinux(replacement, mode);
  const listing = await run('getfacl', [
    '--omit-header',
    '--absolute-names',
    '--no-effective',
    '--',
    original,
  ]);
  const cleared = listing.missing
    ? undefined
    : await run('setfacl', ['-b', '--', replacement]);
  if (listing.missing || cleared?.missing) {
    // Without the tools, a plain replacement is right only where nothing has an ACL to carry or inherit.
    if (
      (await hasLinuxAcl(original)) ||
      (await hasLinuxAcl(replacement)) ||
      (await hasLinuxAcl(dirname(replacement)))
    ) {
      throw new AccessListError(true);
    }
    return;
  }
  if (listing.code !== 0 || cleared?.code !== 0) throw new AccessListError();
  const entries = linuxAclEntries(listing.stdout);
  if (entries.length) {
    // The owning group's entry goes too: with named entries it is apart from the mask, which chmod sets.
    const group = linuxGroupEntry(listing.stdout);
    const set = await run(
      'setfacl',
      ['-M', '-', '--', replacement],
      `${[...(group ? [group] : []), ...entries].join('\n')}\n`
    );
    if (set.code !== 0) throw new AccessListError();
  }
  // The mode again: its group bits are the mask where there are named entries, and group:: where there are none.
  const masked = await run('chmod', [
    (mode & 0o777).toString(8),
    '--',
    replacement,
  ]);
  if (masked.code !== 0) throw new AccessListError();
}

/** The minimal ACL a mode says, as `setfacl --set` takes it: `u::rw-,g::---,o::---` for 0600. */
export function minimalLinuxAcl(mode: number): string {
  const bits = (n: number) =>
    `${n & 4 ? 'r' : '-'}${n & 2 ? 'w' : '-'}${n & 1 ? 'x' : '-'}`;
  return `u::${bits(mode >> 6)},g::${bits(mode >> 3)},o::${bits(mode)}`;
}

/**
 * Linux, an owner-only file: its whole ACL set to the mode's in one update, so no step in between leaves a default
 * ACL's `group::` or named entry able to open it (an open descriptor outlives a later chmod). Without the acl tools
 * that's right only where neither the file nor its folder has an ACL.
 */
async function ownerOnlyOnLinux(path: string, mode: number): Promise<void> {
  const set = await run('setfacl', [
    '--set',
    minimalLinuxAcl(mode),
    '--',
    path,
  ]);
  if (set.missing) {
    if ((await hasLinuxAcl(path)) || (await hasLinuxAcl(dirname(path)))) {
      throw new AccessListError(true);
    }
    return;
  }
  if (set.code !== 0) throw new AccessListError();
}

let windowsUser: Promise<string> | undefined;

/**
 * A Windows tool by its full path in System32: on a PATH that puts Git's or another Unix toolset first, `whoami` is
 * one that knows no `/user`, and nothing earlier on the PATH may stand in for the tools that set a file's DACL.
 */
function system32(tool: string): string {
  return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', tool);
}

/** This process's user's SID (`S-1-5-…`), from `whoami`, asked once. */
function windowsUserSid(): Promise<string> {
  windowsUser ??= run(system32('whoami.exe'), [
    '/user',
    '/fo',
    'csv',
    '/nh',
  ]).then(result => {
    const sid = /"(S-1-[0-9-]+)"/.exec(result.stdout)?.[1];
    if (result.code !== 0 || !sid) {
      windowsUser = undefined;
      throw new AccessListError();
    }
    return sid;
  });
  return windowsUser;
}

/**
 * Windows: a POSIX mode sets no DACL, and a new file takes its directory's inheritable entries. Gives `path` a
 * protected DACL with one entry, full control for this process's user, before it holds anything private; where
 * that can't be done, the write stops.
 */
export async function ownerOnlyOnWindows(path: string): Promise<void> {
  const sid = await windowsUserSid();
  // `/inheritance:r` drops the inherited entries without copying them; a file this module just made has no others.
  const set = await run(system32('icacls.exe'), [
    path,
    '/inheritance:r',
    '/grant:r',
    `*${sid}:(F)`,
  ]);
  if (set.code !== 0) throw new AccessListError();
}

/**
 * Makes a new folder this process's alone before anything is made in it: no ACL entry for anyone else (on Linux no
 * default ACL either, so nothing made inside inherits one) and mode 0700 (`mkdtemp`'s). A file made in it can't be
 * opened by anyone else even while it's empty, so no descriptor opened early outlives a later ACL change: the writer
 * makes a replacement or an owner-only file there and renames it into place. Where that can't be done, it stops.
 */
export async function privateDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') {
    const sid = await windowsUserSid();
    // Inherited by what's made inside: this user alone.
    const set = await run(system32('icacls.exe'), [
      path,
      '/inheritance:r',
      '/grant:r',
      `*${sid}:(OI)(CI)(F)`,
    ]);
    if (set.code !== 0) throw new AccessListError();
    return;
  }
  if (process.platform === 'darwin') {
    const cleared = await run('/bin/chmod', ['-N', path]);
    if (cleared.code !== 0) throw new AccessListError();
    return;
  }
  if (process.platform !== 'linux') return;
  // The default ACL first, so nothing made inside inherits it; then the access ACL as 0700 says, in one update.
  const defaults = await run('setfacl', ['-k', '--', path]);
  if (defaults.missing) {
    if (await hasLinuxAcl(path)) throw new AccessListError(true);
    return;
  }
  if (defaults.code !== 0) throw new AccessListError();
  const set = await run('setfacl', [
    '--set',
    minimalLinuxAcl(0o700),
    '--',
    path,
  ]);
  if (set.code !== 0) throw new AccessListError();
}
