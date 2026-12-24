import { expect } from 'vitest';

// Reads the telemetry events a `vercel` run records. With
// `VERCEL_TELEMETRY_DEBUG=1`, the CLI doesn't send its events. At exit it
// prints them to stderr instead, one JSON object per line, after a header:
//
//   > ['telemetry']: Flushing Events
//   > {"id":"…","eventTime":…,"key":"subcommand:list","value":"ls",…}
//
// `src/util/telemetry/index.ts` in packages/cli prints them
// (`TelemetryEventStore.save`). The driver sets `VERCEL_TELEMETRY_DISABLED=1`,
// which doesn't stop this: the debug path prints before it checks whether
// telemetry is enabled.

/** Pass as a call's `env` to make the CLI print its telemetry events. */
export const TELEMETRY_DEBUG_ENV = { VERCEL_TELEMETRY_DEBUG: '1' } as const;

const HEADER = "> ['telemetry']: Flushing Events";
const EVENT_PREFIX = '> {';
const LABEL_PREFIX = "> ['telemetry']:";

/** One event as the CLI prints it. */
export interface TelemetryEvent {
  readonly id: string;
  readonly eventTime: number;
  readonly key: string;
  readonly value: string;
  readonly sessionId: string;
  readonly invocationId: string;
  readonly teamId: string;
  readonly userId: string;
  readonly projectId: string;
}

/** An event's key and value: what a test asserts. */
export interface TelemetryEntry {
  readonly key: string;
  readonly value: string;
}

/**
 * The events in a run's stderr, in the order the CLI recorded them. Throws
 * when stderr has no `Flushing Events` header, such as for a run without
 * `TELEMETRY_DEBUG_ENV`.
 */
export function telemetryEvents(stderr: string): TelemetryEvent[] {
  const lines = stderr.split(/\r?\n/);
  const start = lines.indexOf(HEADER);
  if (start === -1) {
    throw new Error(
      `no telemetry in stderr: run the CLI with env TELEMETRY_DEBUG_ENV\n--- stderr\n${stderr}`
    );
  }
  return lines
    .slice(start + 1)
    .filter(line => line.startsWith(EVENT_PREFIX))
    .map(line => JSON.parse(line.slice(2)) as TelemetryEvent);
}

const COMMAND_TRACE_PREFIX = `${LABEL_PREFIX} Command trace `;

/**
 * The tags of the run's `vc.cli.command` span, as the CLI queues them for the
 * telemetry bridge. Throws when stderr has no command trace, such as for a
 * run without `TELEMETRY_DEBUG_ENV`.
 */
export function commandTraceTags(stderr: string): Record<string, string> {
  const line = stderr
    .split(/\r?\n/)
    .find(l => l.startsWith(COMMAND_TRACE_PREFIX));
  if (line === undefined) {
    throw new Error(
      `no command trace in stderr: run the CLI with env TELEMETRY_DEBUG_ENV\n--- stderr\n${stderr}`
    );
  }
  const trace = JSON.parse(line.slice(COMMAND_TRACE_PREFIX.length)) as {
    event: { tags: Record<string, string> };
  };
  return trace.event.tags;
}

/** The prefixes of the keys a command records about its own arguments. */
const COMMAND_KEY = /^(subcommand|argument|option|flag|output):/;

/**
 * The global options `src/index.ts` records for every command, before it
 * runs one: `--cwd`, `--local-config`, `--global-config`, `--debug`,
 * `--no-color`, `--scope`, `--token`, `--team` and `--api`.
 */
const ROOT_KEYS = new Set([
  'option:cwd',
  'option:local-config',
  'option:global-config',
  'flag:debug',
  'flag:no-color',
  'option:scope',
  'option:token',
  'option:team',
  'option:api',
]);

/**
 * The events the command itself recorded, as the unit tier's
 * `toHaveTelemetryEvents` sees them: its subcommand, arguments, options,
 * flags and outputs, in order. Leaves out what `src/index.ts` records for
 * every run, such as `version`, `platform`, the global options and
 * `command:<name>`.
 */
export function commandEvents(
  events: readonly TelemetryEvent[]
): TelemetryEntry[] {
  const commandAt = events.findIndex(e => e.key.startsWith('command:'));
  return events
    .filter(
      (e, i) =>
        COMMAND_KEY.test(e.key) &&
        (commandAt === -1 ? !ROOT_KEYS.has(e.key) : i > commandAt)
    )
    .map(({ key, value }) => ({ key, value }));
}

/** `stderr` without the telemetry lines, so a test can assert the rest exactly. */
export function withoutTelemetry(stderr: string): string {
  const lines = stderr.split(/\r?\n/);
  const start = lines.indexOf(HEADER);
  if (start === -1) return stderr;
  const rest = lines
    .slice(start)
    .filter(
      line => !line.startsWith(EVENT_PREFIX) && !line.startsWith(LABEL_PREFIX)
    );
  return [...lines.slice(0, start), ...rest].join('\n');
}

/**
 * Asserts that a run recorded exactly `expected` as its command events
 * (`commandEvents`), in order, and that all its events share one session and
 * one invocation.
 */
export function expectTelemetryEvents(
  run: { readonly stderr: string },
  expected: readonly TelemetryEntry[]
): void {
  const events = telemetryEvents(run.stderr);
  expect(
    new Set(events.map(e => e.sessionId)).size,
    'events from more than one session'
  ).toBeLessThanOrEqual(1);
  expect(
    new Set(events.map(e => e.invocationId)).size,
    'events from more than one invocation'
  ).toBeLessThanOrEqual(1);
  expect(commandEvents(events)).toEqual(expected);
}
