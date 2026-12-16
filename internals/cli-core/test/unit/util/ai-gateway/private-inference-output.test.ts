import { beforeEach, describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import {
  formatTable,
  reportFailure,
  type Failure,
} from '../../../../src/util/ai-gateway/private-inference-output';

function human(failure: Omit<Failure, 'reason'>) {
  client.reset();
  client.setArgv('ai-gateway', 'private-inference');
  reportFailure(client, false, { reason: 'api_error', ...failure });
  return stripAnsi(client.stderr.getFullOutput());
}

function json(failure: Failure) {
  const exitCode = reportFailure(client, true, failure);
  const lines = client.stderr.getFullOutput().trim().split('\n');
  return { exitCode, document: JSON.parse(lines[lines.length - 1]) };
}

describe('reportFailure', () => {
  beforeEach(() => {
    client.setArgv('ai-gateway', 'private-inference');
  });

  it('aligns rows at the standard column, or two spaces past the widest label', () => {
    const row: [string, string] = ['Vercel API', 'Unavailable'];
    expect(human({ message: 'A.', detail: [row] })).toContain(
      '  Vercel API      Unavailable\n'
    );
    expect(
      human({ message: 'B.', detail: [row, ['Connection Type Row', 'Long']] })
    ).toContain(
      '  Vercel API           Unavailable\n  Connection Type Row  Long\n'
    );
  });

  it('keeps a long option label apart from its issue', () => {
    const issues = [
      { field: 'connection-type', message: 'Use openai or anthropic.' },
      { field: 'name', message: 'Use up to 100 characters.' },
    ];
    expect(human({ message: 'Invalid options.', issues })).toContain(
      '  --connection-type  Use openai or anthropic.\n' +
        '  --name             Use up to 100 characters.\n'
    );
  });

  it('writes status, userActionRequired, and retryable only when given', () => {
    expect(
      json({
        status: 'action_required',
        reason: 'missing_value',
        message: "Can't create a private provider without an API key.",
        userActionRequired: true,
        retryable: false,
      })
    ).toMatchObject({
      exitCode: 2,
      document: {
        status: 'action_required',
        userActionRequired: true,
        retryable: false,
      },
    });

    const { document } = json({ reason: 'not_found', message: 'Gone.' });
    expect(document).toMatchObject({ status: 'error', reason: 'not_found' });
    expect(document).not.toHaveProperty('userActionRequired');
    expect(document).not.toHaveProperty('retryable');
    expect(document).not.toHaveProperty('data');
  });

  it('keeps recovery and detail rows in data under --json', () => {
    const { document } = json({
      reason: 'api_error',
      message: 'Failed to list private providers.',
      detail: [['Vercel API', 'Database unavailable (500)']],
      recovery: 'Ask a team owner for a role that can, such as Developer.',
      data: { httpStatus: 500 },
    });
    expect(document).not.toHaveProperty('hint');
    expect(document.data).toEqual({
      httpStatus: 500,
      recovery: 'Ask a team owner for a role that can, such as Developer.',
      detail: [{ label: 'Vercel API', value: 'Database unavailable (500)' }],
    });
  });
});

describe('formatTable', () => {
  const rows = [['acme\tvllm', 'line\nbreak', '']];

  it('shows tabs in non-TTY cells as \\t', () => {
    client.stdout.isTTY = false;
    expect(formatTable(client, ['Name', 'Note', 'Status'], rows)).toBe(
      'Name\tNote\tStatus\nacme\\tvllm\tline\\nbreak\t-\n'
    );
  });

  it('strips tabs from terminal cells', () => {
    client.stdout.isTTY = true;
    const tty = stripAnsi(
      formatTable(client, ['Name', 'Note', 'Status'], rows)
    );
    expect(tty).toContain('acmevllm');
    expect(tty).not.toContain('\t');
  });
});
