/**
 * Records the program of each child process that a test starts. Use it as
 * the factory result of `vi.mock('node:child_process', ...)`:
 *
 *   vi.mock('node:child_process', async importOriginal => {
 *     const { recordStarts } = await import('<path>/child-process-starts');
 *     return recordStarts(await importOriginal());
 *   });
 *
 * The calls still run. Empty `started` before each test.
 */
export const started: string[] = [];

/** The starts of Git, by bare name or by path. */
export function gitStarts(): string[] {
  return started.filter(program =>
    /(^|[\\/\s])git(\.exe)?(\s|$)/i.test(program)
  );
}

export function recordStarts(
  actual: typeof import('node:child_process')
): typeof import('node:child_process') {
  const record = <T extends (...args: never[]) => unknown>(start: T): T =>
    new Proxy(start, {
      apply(target, thisArg, args) {
        started.push(String(args[0]));
        return Reflect.apply(target, thisArg, args);
      },
    });
  return {
    ...actual,
    exec: record(actual.exec),
    execFile: record(actual.execFile),
    execFileSync: record(actual.execFileSync),
    execSync: record(actual.execSync),
    spawn: record(actual.spawn),
    spawnSync: record(actual.spawnSync),
  };
}
