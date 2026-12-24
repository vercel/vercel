import { beforeAll, describe, expect, it } from 'vitest';
import {
  help,
  registerCommandPaths,
  resolveHelpTarget,
} from '../../../../src/commands/help';
import { getCommandDocuments } from '../../../../src/commands/help-command/search';
import {
  drivesCommand,
  filesSubcommand,
} from '../../../../src/commands/drives/command';
import { renderCommandHelp } from '../../../../src/commands/print-command-help';

describe('drives help', () => {
  beforeAll(() => {
    registerCommandPaths([drivesCommand]);
  });

  it('shows every drive command', () => {
    expect(
      help(drivesCommand, { stream: { isTTY: false }, columns: 80 })
    ).toMatchSnapshot();
  });

  it.each(drivesCommand.subcommands)('shows $name help', command => {
    expect(
      help(command, {
        parent: drivesCommand,
        stream: { isTTY: false },
        columns: 80,
      })
    ).toMatchSnapshot();
  });

  it.each(filesSubcommand.subcommands)('shows files $name help', command => {
    expect(
      help(command, {
        parent: filesSubcommand,
        stream: { isTTY: false },
        columns: 80,
      })
    ).toMatchSnapshot();
  });

  it('lists the files, export, import, and mount commands in drive help and help search', () => {
    const text = help(drivesCommand, { stream: { isTTY: false }, columns: 80 });
    for (const name of ['files', 'export', 'import', 'mount']) {
      expect(text).toMatch(new RegExp(`^ +${name}\\b`, 'm'));
    }
    const paths = getCommandDocuments([drivesCommand]).map(document =>
      document.path.join(' ')
    );
    expect(paths).toEqual(
      expect.arrayContaining([
        'drives list',
        'drives files list',
        'drives export',
        'drives import',
        'drives mount',
      ])
    );
  });

  it('resolves help for the files, export, import, and mount commands', () => {
    expect(
      resolveHelpTarget(drivesCommand, ['files', 'list', '--help'])
    ).toMatchObject({
      command: { name: 'list' },
      parent: { name: 'files' },
      unknownSegment: undefined,
    });
    expect(
      resolveHelpTarget(drivesCommand, ['export', '--help'])
    ).toMatchObject({ command: { name: 'export' }, unknownSegment: undefined });
    expect(
      resolveHelpTarget(drivesCommand, ['import', '--help'])
    ).toMatchObject({ command: { name: 'import' }, unknownSegment: undefined });
    expect(resolveHelpTarget(drivesCommand, ['mount', '--help'])).toMatchObject(
      { command: { name: 'mount' }, unknownSegment: undefined }
    );
  });

  it.each(['ls', 'rm', 'remove', 'del'])('resolves the %s alias', alias => {
    expect(resolveHelpTarget(drivesCommand, [alias, '--help'])).toMatchObject({
      command: { name: alias === 'ls' ? 'list' : 'delete' },
      unknownSegment: undefined,
    });
  });

  it('shows the snapshot list help through its alias', () => {
    expect(
      renderCommandHelp('drives', ['snapshots', 'ls'], {
        stream: { isTTY: false },
        columns: 80,
      })
    ).toMatchSnapshot();
  });
  it('shows snapshot fork help', () => {
    expect(
      renderCommandHelp('drives', ['snapshots', 'fork'], {
        stream: { isTTY: false },
        columns: 80,
      })
    ).toMatchSnapshot();
  });
  it('shows snapshot delete help', () => {
    expect(
      renderCommandHelp('drives', ['snapshots', 'delete'], {
        stream: { isTTY: false },
        columns: 80,
      })
    ).toMatchSnapshot();
  });
});
