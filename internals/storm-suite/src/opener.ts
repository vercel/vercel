import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { expect } from 'vitest';

// A stub browser opener. The CLI opens URLs with the `open` package, which
// spawns `xdg-open` on Linux and `open` on macOS. A test puts the stub first
// on a call's `PATH` (`env: { PATH: stub.path }`), so the CLI runs it instead
// of a browser, and reads the URLs it got. The stubs are POSIX shell scripts,
// so they work on Linux and macOS only.

export interface StubOpener {
  /** `PATH` with the stub's directory first. */
  readonly path: string;
  /** The file the stub appends each argument to, one per line. */
  readonly opened: string;
}

/**
 * Write `xdg-open` and `open` scripts in `dir` that append their arguments to
 * `<dir>/opened.txt`, and return the `PATH` that puts them first.
 */
export function stubOpener(
  dir: string,
  hostPath: string = process.env.PATH ?? ''
): StubOpener {
  const opened = join(dir, 'opened.txt');
  for (const name of ['xdg-open', 'open']) {
    const script = join(dir, name);
    writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${opened}'\n`);
    chmodSync(script, 0o755);
  }
  return { path: `${dir}${delimiter}${hostPath}`, opened };
}

/** The URLs the stub received. The opener runs detached, so this polls. */
export async function openedUrls(stub: StubOpener): Promise<string[]> {
  await expect.poll(() => existsSync(stub.opened)).toBe(true);
  return readFileSync(stub.opened, 'utf8').trim().split('\n');
}
