import { describe, expect, it } from 'vitest';
import { connectorApprovalArgv } from '../../../../src/util/connex/approval-argv';

const command = {
  name: 'delete',
  aliases: ['rm'],
  options: [
    { name: 'confirm-name', shorthand: null, type: String },
    { name: 'yes', shorthand: 'y', type: Boolean },
  ],
};
const base = ['node', 'vercel', 'connect'];

describe('connectorApprovalArgv', () => {
  it('replaces the argument, not an option value that matches it', () => {
    expect(
      connectorApprovalArgv(
        [...base, 'delete', '--confirm-name', 'my-bot', 'my-bot'],
        command,
        'my-bot',
        'scl_1'
      )
    ).toEqual([...base, 'delete', '--confirm-name', 'my-bot', 'scl_1']);
  });

  it('leaves a global option value that matches the UID alone', () => {
    expect(
      connectorApprovalArgv(
        [...base, '--scope', 'my-bot', 'rm', 'my-bot'],
        command,
        'my-bot',
        'scl_1'
      )
    ).toEqual([...base, '--scope', 'my-bot', 'rm', 'scl_1']);
  });

  it('treats --option=value as one argument and boolean flags as none', () => {
    expect(
      connectorApprovalArgv(
        [...base, 'delete', '--confirm-name=my-bot', '-y', 'my-bot'],
        command,
        'my-bot',
        'scl_1'
      )
    ).toEqual([...base, 'delete', '--confirm-name=my-bot', '-y', 'scl_1']);
  });

  it('finds the argument after --', () => {
    expect(
      connectorApprovalArgv(
        [...base, 'delete', '--', '-my-bot'],
        command,
        '-my-bot',
        'scl_1'
      )
    ).toEqual([...base, 'delete', '--', 'scl_1']);
  });

  it('returns undefined when chosen by ID or not found', () => {
    expect(
      connectorApprovalArgv(
        [...base, 'delete', 'scl_1'],
        command,
        'scl_1',
        'scl_1'
      )
    ).toBeUndefined();
    expect(
      connectorApprovalArgv([...base, 'delete'], command, 'my-bot', 'scl_1')
    ).toBeUndefined();
  });
});
