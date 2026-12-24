import { describe, expect, test } from 'vitest';
import {
  commandEvents,
  commandTraceTags,
  expectTelemetryEvents,
  telemetryEvents,
  withoutTelemetry,
} from './telemetry.ts';

function event(key: string, value: string, invocationId = 'inv-1'): string {
  return `> ${JSON.stringify({
    id: `id-${key}`,
    eventTime: 1,
    key,
    value,
    sessionId: 'session-1',
    invocationId,
    teamId: 'team_1',
    userId: 'user_1',
    projectId: 'NO_PROJECT_ID',
  })}`;
}

const RUN = [
  'Vercel CLI 65.9.0',
  'Error: Project not found',
  "> ['telemetry']: Flushing Events",
  event('invocation_id', 'inv-1'),
  event('version', '65.9.0'),
  event('option:global-config', '[REDACTED]'),
  event('option:scope', '[REDACTED]'),
  event('option:token', '[REDACTED]'),
  event('command:project', 'project'),
  event('subcommand:list', 'ls'),
  event('flag:update-required', 'TRUE'),
  event('agent_command_outcome', '{}'),
  event('project_id', 'NO_PROJECT_ID'),
  `> ['telemetry']: Command trace {"event":{}}`,
].join('\n');

describe('telemetryEvents', () => {
  test('reads every event after the header, in order', () => {
    expect(telemetryEvents(RUN).map(e => e.key)).toEqual([
      'invocation_id',
      'version',
      'option:global-config',
      'option:scope',
      'option:token',
      'command:project',
      'subcommand:list',
      'flag:update-required',
      'agent_command_outcome',
      'project_id',
    ]);
  });

  test('throws, with the stderr, when the run printed no telemetry', () => {
    expect(() => telemetryEvents('Error: nope')).toThrow(
      /no telemetry in stderr[\s\S]*Error: nope/
    );
  });
});

describe('commandEvents', () => {
  test("keeps the command's own events after `command:<name>`", () => {
    expect(commandEvents(telemetryEvents(RUN))).toEqual([
      { key: 'subcommand:list', value: 'ls' },
      { key: 'flag:update-required', value: 'TRUE' },
    ]);
  });

  test('without `command:<name>`, as for `--help`, leaves out the global options', () => {
    const help = [
      "> ['telemetry']: Flushing Events",
      event('version', '65.9.0'),
      event('option:global-config', '[REDACTED]'),
      event('flag:help', 'project:ls'),
    ].join('\n');
    expect(commandEvents(telemetryEvents(help))).toEqual([
      { key: 'flag:help', value: 'project:ls' },
    ]);
  });
});

describe('withoutTelemetry', () => {
  test('drops the header, the events and the command trace', () => {
    expect(withoutTelemetry(RUN)).toBe(
      'Vercel CLI 65.9.0\nError: Project not found'
    );
  });

  test('leaves stderr without telemetry as it is', () => {
    expect(withoutTelemetry('a\nb')).toBe('a\nb');
  });
});

describe('commandTraceTags', () => {
  test('reads the tags of the command span', () => {
    const run = `> ['telemetry']: Command trace {"event":{"tags":{"auth":"dpop"}}}`;
    expect(commandTraceTags(`Vercel CLI 65.9.0\n${run}`)).toEqual({
      auth: 'dpop',
    });
  });

  test('throws, with the stderr, when the run printed no command trace', () => {
    expect(() => commandTraceTags('Error: boom')).toThrow(
      /no command trace in stderr[\s\S]*Error: boom/
    );
  });
});

describe('expectTelemetryEvents', () => {
  test('passes on the exact command events', () => {
    expectTelemetryEvents({ stderr: RUN }, [
      { key: 'subcommand:list', value: 'ls' },
      { key: 'flag:update-required', value: 'TRUE' },
    ]);
  });

  test('fails on a missing or extra event', () => {
    expect(() =>
      expectTelemetryEvents({ stderr: RUN }, [
        { key: 'subcommand:list', value: 'ls' },
      ])
    ).toThrow();
  });

  test('fails when the events come from two invocations', () => {
    const two = [
      "> ['telemetry']: Flushing Events",
      event('subcommand:list', 'ls', 'inv-1'),
      event('flag:yes', 'TRUE', 'inv-2'),
    ].join('\n');
    expect(() =>
      expectTelemetryEvents({ stderr: two }, [
        { key: 'subcommand:list', value: 'ls' },
        { key: 'flag:yes', value: 'TRUE' },
      ])
    ).toThrow(/more than one invocation/);
  });
});
