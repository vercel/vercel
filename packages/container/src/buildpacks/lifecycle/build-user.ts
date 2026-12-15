import {
  closeSync,
  constants,
  fstatSync,
  lchownSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { BUILD_GROUP_ID, BUILD_USER_ID } from './lifecycle';

const BUILD_USER_NAME = 'cnb';

const BUILD_USER_DIRECTORIES = ['layers', 'platform', 'workspace', 'home/cnb'];

interface AccountEntry {
  kind: 'user' | 'group';
  file: string;
  fields: string[];
  /** Indices of fields that must match an existing account. */
  identity: number[];
}

const BUILD_GROUP_ENTRY: AccountEntry = {
  kind: 'group',
  file: 'etc/group',
  fields: [BUILD_USER_NAME, 'x', String(BUILD_GROUP_ID), ''],
  identity: [0, 2],
};

const BUILD_USER_ENTRY: AccountEntry = {
  kind: 'user',
  file: 'etc/passwd',
  fields: [
    BUILD_USER_NAME,
    'x',
    String(BUILD_USER_ID),
    String(BUILD_GROUP_ID),
    '',
    `/home/${BUILD_USER_NAME}`,
    '/bin/sh',
  ],
  identity: [0, 2, 3],
};

/**
 * Paths inside a mounted image rootfs. An absolute symlink in the image would
 * resolve on the host, so no operation follows one.
 */
class MountedRootfs {
  constructor(private readonly root: string) {
    if (!isAbsolute(root)) {
      throw new Error(`Expected the build image's mount point, got "${root}".`);
    }
  }

  ensureDirectory(relativePath: string): string {
    return this.directory(relativePath, true);
  }

  readFile(relativePath: string): string {
    const fd = this.openFile(relativePath, constants.O_RDONLY);
    try {
      return readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  }

  appendFile(relativePath: string, text: string): void {
    const fd = this.openFile(
      relativePath,
      constants.O_WRONLY | constants.O_APPEND
    );
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
  }

  private directory(relativePath: string, create: boolean): string {
    let path = this.root;
    for (const component of relativePath.split('/')) {
      path = join(path, component);
      const stat = lstatIfPresent(path);
      if (!stat && create) {
        mkdirSync(path, { mode: 0o755 });
      } else if (!stat?.isDirectory()) {
        throw new Error(
          `/${relativePath} in the build image is missing or not a directory.`
        );
      }
    }
    return path;
  }

  private openFile(relativePath: string, flags: number): number {
    const separator = relativePath.lastIndexOf('/');
    const parent = this.directory(relativePath.slice(0, separator), false);
    const fd = openSync(
      join(parent, relativePath.slice(separator + 1)),
      flags | constants.O_NOFOLLOW
    );
    if (!fstatSync(fd).isFile()) {
      closeSync(fd);
      throw new Error(`/${relativePath} in the build image is not a file.`);
    }
    return fd;
  }
}

function lstatIfPresent(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function addAccount(rootfs: MountedRootfs, entry: AccountEntry): void {
  const contents = rootfs.readFile(entry.file);
  const [name, , id] = entry.fields;
  const matches = contents.split('\n').filter(line => {
    const [lineName, , lineId] = line.split(':');
    return lineName === name || lineId === id;
  });
  const conflict = matches.find(line => {
    const fields = line.split(':');
    return entry.identity.some(i => fields[i] !== entry.fields[i]);
  });
  if (conflict !== undefined) {
    throw new Error(
      `Cannot add the ${name} build ${entry.kind} to the build image: /${entry.file} already has "${conflict}".`
    );
  }
  if (matches.length > 0) return;
  const separator = contents === '' || contents.endsWith('\n') ? '' : '\n';
  rootfs.appendFile(entry.file, `${separator}${entry.fields.join(':')}\n`);
}

// Non-interactive builds don't need the shadow entry or /etc/skel files that
// `useradd -m` creates.
export function addBuildUser(mountPoint: string): void {
  const rootfs = new MountedRootfs(mountPoint);
  addAccount(rootfs, BUILD_GROUP_ENTRY);
  addAccount(rootfs, BUILD_USER_ENTRY);
  for (const directory of BUILD_USER_DIRECTORIES) {
    lchownSync(
      rootfs.ensureDirectory(directory),
      BUILD_USER_ID,
      BUILD_GROUP_ID
    );
  }
}
