import {
  appendFile,
  chmod,
  readFile,
  readdir,
  rename,
  stat,
} from 'node:fs/promises';
import { join } from 'node:path';
import { scrubSecretValues, scrubSecretText } from './secrets';
import { agentSetupStateDir, ensurePrivateDir } from './state';

const MAX_LOG_BYTES = 512 * 1024;
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FILE = /^([a-z0-9][a-z0-9-]{0,63})\.log(?:\.1)?$/;

export function setupLogDir(home: string): string {
  return join(agentSetupStateDir(home), 'logs');
}

export interface SetupLogEvent {
  op: string;
  level?: 'info' | 'warn' | 'error';
  message?: string;
  agents?: string[];
  ok?: boolean;
  durationMs?: number;
  error?: string;
  data?: Record<string, unknown>;
}

export interface SetupLogLine {
  /** The writer's name: one file each (an app, its helper). */
  file: string;
  time?: string;
  text: string;
}

/** Scrubbed before it's serialized, so a key in an error never reaches the disk. A failed write never throws. */
export async function appendSetupLog(
  dir: string,
  name: string,
  event: SetupLogEvent,
  secrets: readonly string[] = []
): Promise<void> {
  if (!NAME.test(name)) {
    throw new Error(
      `A setup log name is lowercase letters, digits and dashes, not "${name}".`
    );
  }
  try {
    await ensurePrivateDir(dir);
    const path = join(dir, `${name}.log`);
    const size = (await stat(path).catch(() => undefined))?.size ?? 0;
    if (size > MAX_LOG_BYTES) {
      await rename(path, `${path}.1`).catch(error => {
        if (error?.code !== 'ENOENT') throw error;
      });
    }
    const line = JSON.stringify(
      scrubSecretValues(
        {
          time: new Date().toISOString(),
          level:
            event.level ??
            (event.error || event.ok === false ? 'error' : 'info'),
          ...event,
        },
        secrets
      )
    );
    await appendFile(path, `${line}\n`, { mode: 0o600 });
    await chmod(path, 0o600);
  } catch {}
}

function scrubbedLine(raw: string): { time?: string; text: string } {
  try {
    const parsed = scrubSecretValues(JSON.parse(raw) as unknown);
    const time = (parsed as { time?: unknown })?.time;
    return {
      time: typeof time === 'string' ? time : undefined,
      text: JSON.stringify(parsed),
    };
  } catch {
    return { text: scrubSecretText(raw) };
  }
}

/** The last `max` lines across every writer's log, oldest first, scrubbed again as they're read. */
export async function readSetupLogs(
  dir: string,
  max = 300
): Promise<SetupLogLine[]> {
  const names = (await readdir(dir).catch(() => [] as string[]))
    .filter(name => FILE.test(name))
    .sort(
      (a, b) =>
        FILE.exec(a)![1].localeCompare(FILE.exec(b)![1]) ||
        Number(b.endsWith('.1')) - Number(a.endsWith('.1'))
    );
  const lines: SetupLogLine[] = [];
  for (const name of names) {
    const text = await readFile(join(dir, name), 'utf8').catch(() => '');
    for (const raw of text.split('\n')) {
      if (raw.trim())
        lines.push({ file: FILE.exec(name)![1], ...scrubbedLine(raw) });
    }
  }
  lines.sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''));
  return lines.slice(-max);
}
