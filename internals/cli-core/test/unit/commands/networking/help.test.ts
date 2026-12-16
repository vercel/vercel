import stripAnsi from 'strip-ansi';
import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import {
  printCommandHelp,
  printGroupHelp,
} from '../../../../src/commands/print-command-help';
import { project, run } from './fixtures';

describe('networking metadata and telemetry', () => {
  it.each([
    'context',
    'list',
    'inspect',
    'create',
    'update',
    'delete',
  ])('provides offline nested %s help with full breadcrumbs', action => {
    const code = printCommandHelp(client, 'networking', [
      'privatelink',
      action,
      '--help',
    ]);

    expect(code).toBe(0);
    expect(client.stdout.getFullOutput()).toContain(
      `vercel networking privatelink ${action}`
    );
    expect(client.stdout.getFullOutput()).not.toContain('--kind');

    const help = stripAnsi(client.stdout.getFullOutput());

    expect(help.slice(help.indexOf('Examples:'))).toContain(
      `vercel networking privatelink ${action} `
    );
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('shows both bare groups offline', () => {
    expect(printGroupHelp(client, 'networking', [])).toBe(0);
    expect(printGroupHelp(client, 'networking', ['privatelink'])).toBe(0);
    expect(client.stdout.getFullOutput()).toContain(
      'Manage interface endpoints'
    );
  });

  it('uses the standard human help renderer with --json', () => {
    expect(
      printCommandHelp(client, 'networking', [
        'privatelink',
        'create',
        '--help',
        '--json',
      ])
    ).toBe(0);
    expect(client.stdout.getFullOutput()).toContain(
      'vercel networking privatelink create'
    );
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('tracks canonical operation and option presence without names or service values', async () => {
    project();
    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.json([])
    );
    expect(
      await run('ls', '--project', 'secret-project', '--limit', '12', '--json')
    ).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:privatelink', value: 'privatelink' },
      { key: 'subcommand:list', value: 'ls' },
      { key: 'option:project', value: '[REDACTED]' },
      { key: 'option:limit', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });
});
