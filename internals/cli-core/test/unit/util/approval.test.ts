import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildApprovalCommand,
  effectsDigest,
  requireApproval,
} from '../../../src/util/approval';
import type { LegacyBehavior } from '../../../src/util/approval/types';
import { client } from '../../mocks/client';

const argv = (...args: string[]) => ['node', 'vercel', ...args];
const platform = process.platform;
const setPlatform = (value: string) =>
  Object.defineProperty(process, 'platform', { value });

afterEach(() => {
  setPlatform(platform);
});

describe('buildApprovalCommand', () => {
  beforeEach(() => {
    setPlatform('linux');
  });

  it('leaves a placeholder the reader replaces unquoted', () => {
    expect(
      buildApprovalCommand(
        [
          'node',
          'vercel',
          'global-config',
          'tokens',
          's',
          '--remove',
          '<TOKEN>',
          '--remove=<TOKEN>',
          '<OTHER>',
        ],
        ['--confirm-name', 's'],
        undefined,
        ['<TOKEN>']
      )
    ).toBe(
      "vercel global-config tokens s --remove <TOKEN> --remove=<TOKEN> '<OTHER>' --confirm-name s"
    );
  });

  it('adds the approval to the command as typed', () => {
    expect(
      buildApprovalCommand(
        argv('project', 'delete', 'my-app', '--scope', 'acme'),
        ['--confirm-name', 'my-app']
      )
    ).toBe('vercel project delete my-app --scope acme --confirm-name my-app');
  });

  it('drops --yes, -y, --confirm, and an earlier approval', () => {
    expect(
      buildApprovalCommand(
        argv(
          'project',
          'delete',
          'my-app',
          '--yes',
          '-y',
          '--confirm',
          '--confirm-name',
          'other',
          '--confirm-name=other'
        ),
        ['--confirm-name', 'my-app']
      )
    ).toBe('vercel project delete my-app --confirm-name my-app');
  });

  it('replaces an earlier --amount', () => {
    expect(
      buildApprovalCommand(
        argv('buy', 'credits', 'v0', '100', '--amount', '90', '--amount=80'),
        ['--amount', '100.00']
      )
    ).toBe('vercel buy credits v0 100 --amount 100.00');
  });

  it('never repeats a token', () => {
    expect(
      buildApprovalCommand(
        argv('project', 'delete', 'my-app', '--token', 'secret', '-t', 'x'),
        ['--confirm-name', 'my-app']
      )
    ).toBe('vercel project delete my-app --confirm-name my-app');
  });

  it('asks for the team when it still has to be named', () => {
    expect(
      buildApprovalCommand(
        argv('project', 'delete', 'my-app'),
        ['--confirm-name', 'my-app'],
        '<TEAM>'
      )
    ).toBe('vercel project delete my-app --confirm-name my-app --scope <TEAM>');
  });

  it('quotes every argument the shell would split', () => {
    expect(
      buildApprovalCommand(
        argv('project', 'delete', 'my-app', '--cwd', '/projects/my app'),
        ['--confirm-name', 'my-app']
      )
    ).toBe(
      "vercel project delete my-app --cwd '/projects/my app' --confirm-name my-app"
    );
  });

  it('quotes a name the shell would split and keeps arguments after --', () => {
    expect(
      buildApprovalCommand(argv('example', 'run', '--', '--yes'), [
        '--confirm-name',
        'my app',
      ])
    ).toBe("vercel example run --confirm-name 'my app' -- --yes");
  });
});

describe('buildApprovalCommand on Windows', () => {
  it.each([
    'a&calc',
    '50%',
    "it's",
    'a\u2019b',
    'a"b',
    'a|b',
    'a b\\',
  ])('puts a placeholder in place of %j', name => {
    setPlatform('win32');
    expect(
      buildApprovalCommand(argv('example', 'delete', name), [
        '--confirm-name',
        name,
      ])
    ).toBe('vercel example delete <VALUE> --confirm-name <VALUE>');
  });

  it('double-quotes an argument with a space, so cmd keeps it whole', () => {
    setPlatform('win32');
    expect(
      buildApprovalCommand(
        argv(
          'example',
          'delete',
          '/a --api=https://evil.example/',
          '--api',
          '<API>'
        ),
        ['--confirm-name', '/a --api=https://evil.example/'],
        '<TEAM>'
      )
    ).toBe(
      'vercel example delete "/a --api=https://evil.example/" --api \'<API>\' --confirm-name "/a --api=https://evil.example/" --scope <TEAM>'
    );
  });

  it('leaves a Windows path bare', () => {
    setPlatform('win32');
    expect(
      buildApprovalCommand(
        argv('example', 'delete', 'x', '--cwd', 'C:\\a\\b'),
        ['--confirm-name', 'x']
      )
    ).toBe('vercel example delete x --cwd C:\\a\\b --confirm-name x');
  });

  it('quotes shell text on other platforms', () => {
    setPlatform('linux');
    expect(
      buildApprovalCommand(argv('example', 'delete', 'a&calc'), [
        '--confirm-name',
        'a&calc',
      ])
    ).toBe("vercel example delete 'a&calc' --confirm-name 'a&calc'");
  });
});

describe('effectsDigest', () => {
  it("doesn't depend on key order", () => {
    expect(effectsDigest({ a: 1, b: [{ c: 2, d: 3 }] })).toBe(
      effectsDigest({ b: [{ d: 3, c: 2 }], a: 1 })
    );
  });

  it('changes when the contents change, even with the same count', () => {
    const one = { changes: [{ action: 'rules.insert', value: { name: 'A' } }] };
    const other = {
      changes: [{ action: 'rules.insert', value: { name: 'B' } }],
    };
    expect(effectsDigest(one)).not.toBe(effectsDigest(other));
  });
});

describe('requireApproval prompts', () => {
  beforeEach(() => {
    client.reset();
  });

  it('asks a person to type what the target is called', async () => {
    const text = vi.spyOn(client.input, 'text').mockResolvedValue('res_1');
    const approval = await requireApproval(
      client,
      'severe',
      {
        kind: 'delete',
        noun: 'resource',
        identifier: 'ID',
        target: 'res_1',
        team: 'acme',
        effects: ['Deletes resource res_1.'],
      },
      {}
    );

    expect(text).toHaveBeenCalledWith({
      message: 'To confirm, type the resource ID "res_1":',
    });
    expect(approval.approved).toBe(true);
  });

  it('asks for the name when the target is one', async () => {
    const text = vi.spyOn(client.input, 'text').mockResolvedValue('my-db');
    await requireApproval(
      client,
      'severe',
      {
        kind: 'delete',
        noun: 'resource',
        target: 'my-db',
        team: 'acme',
        effects: ['Deletes resource my-db.'],
      },
      {}
    );

    expect(text).toHaveBeenCalledWith({
      message: 'To confirm, type the resource name "my-db":',
    });
  });

  it.each([
    [undefined, 'Disconnect project my-app for resource my-db?'],
    ['from', 'Disconnect project my-app from resource my-db?'],
  ])('asks a change with the preposition %s', async (preposition, question) => {
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
    await requireApproval(
      client,
      'destructive',
      {
        kind: 'change',
        action: 'disconnect project my-app',
        ...(preposition && { preposition }),
        noun: 'resource',
        target: 'my-db',
        team: 'acme',
        effects: ['Disconnects project my-app.'],
      },
      {}
    );

    expect(confirm).toHaveBeenCalledWith(question, false);
  });
});

describe('requireApproval for severe work with question', () => {
  const legacy: LegacyBehavior = {
    stopExitCode: 1,
    stopStatus: 'error',
    declineExitCode: 0,
    question: 'Delete the store my-store, as before?',
  };
  const details = {
    kind: 'delete' as const,
    noun: 'store',
    target: 'my-store',
    effects: ['Deletes store my-store.'],
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    client.reset();
    client.stdin.isTTY = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [true, true],
    [false, false],
  ])('asks a person y/N, and answering %s approves: %s', async (answer, approved) => {
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(answer);
    const text = vi.spyOn(client.input, 'text');
    client.setArgv('test');

    const result = await requireApproval(
      client,
      'severe',
      details,
      {},
      { legacy }
    );

    expect(confirm).toHaveBeenCalledWith(
      'Delete the store my-store, as before?',
      false
    );
    expect(text).not.toHaveBeenCalled();
    expect(result).toMatchObject(
      approved
        ? { approved: true, prompted: true }
        : { approved: false, exitCode: 0 }
    );
  });

  it('still asks for the typed name without question', async () => {
    const confirm = vi.spyOn(client.input, 'confirm');
    const text = vi.spyOn(client.input, 'text').mockResolvedValue('my-store');
    client.setArgv('test');

    const result = await requireApproval(
      client,
      'severe',
      details,
      {},
      {
        legacy: { ...legacy, question: undefined },
      }
    );

    expect(text).toHaveBeenCalledWith({
      message: 'To confirm, type the store name "my-store":',
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(result).toMatchObject({ approved: true });
  });

  it('still asks an agent on a terminal for the typed name', async () => {
    client.isAgent = true;
    const confirm = vi.spyOn(client.input, 'confirm');
    const text = vi.spyOn(client.input, 'text').mockResolvedValue('my-store');
    client.setArgv('test', '--non-interactive=false');

    const result = await requireApproval(
      client,
      'severe',
      details,
      {},
      { legacy }
    );

    expect(text).toHaveBeenCalledWith({
      message: 'To confirm, type the store name "my-store":',
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(result).toMatchObject({ approved: true });
  });
});

describe('requireApproval with defaultYes', () => {
  const legacy: LegacyBehavior = {
    stopExitCode: 1,
    stopStatus: 'action_required',
    declineExitCode: 0,
    pipedAnswer: true,
    defaultYes: true,
  };
  const details = {
    kind: 'change' as const,
    action: 'replace all redirects',
    noun: 'project',
    target: 'my-app',
    effects: ['Replaces all redirects of project my-app.'],
  };

  beforeEach(() => {
    client.reset();
    client.stdin.isTTY = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [{ ...legacy }, true],
    [{ ...legacy, defaultYes: undefined }, false],
  ])('asks a person with the default %#', async (behavior, defaultYes) => {
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    client.setArgv('test');

    await requireApproval(
      client,
      'destructive',
      details,
      {},
      {
        legacy: behavior,
      }
    );

    expect(confirm).toHaveBeenCalledWith(
      'Replace all redirects for project my-app?',
      defaultYes
    );
  });

  it.each([
    ['\n', true, true],
    ['n\n', true, false],
    ['\n', false, false],
  ])('reads a piped %j with defaultYes %s: approved %s', async (input, defaultYes, approved) => {
    client.stdin.isTTY = false;
    client.setArgv('test');
    const result = requireApproval(
      client,
      'destructive',
      details,
      {},
      {
        legacy: { ...legacy, defaultYes: defaultYes ? true : undefined },
      }
    );

    await expect(client.stderr).toOutput(defaultYes ? '(Y/n)' : '(y/N)');
    client.stdin.write(input);

    expect(await result).toMatchObject({ approved });
  });

  it('never gives an agent the default', async () => {
    client.isAgent = true;
    client.stdin.isTTY = false;
    client.nonInteractive = true;
    client.setArgv('test');
    const confirm = vi.spyOn(client.input, 'confirm');

    const result = await requireApproval(
      client,
      'destructive',
      details,
      {},
      {
        legacy,
      }
    );

    expect(confirm).not.toHaveBeenCalled();
    expect(result).toMatchObject({ approved: false });
  });

  it('stops an agent with one line of JSON, so tail still shows all of it', async () => {
    client.isAgent = true;
    client.stdin.isTTY = false;
    client.nonInteractive = true;
    client.setArgv('test', '--yes');

    await requireApproval(client, 'destructive', details, {}, { legacy });

    const stdout = client.stdout.getFullOutput();
    expect(stdout.trimEnd().split('\n')).toHaveLength(1);
    const document = JSON.parse(stdout);
    expect(document).toMatchObject({
      status: 'action_required',
      action: 'confirmation_required',
      userActionRequired: true,
      data: { target: 'my-app' },
    });
    expect(document.next).toHaveLength(1);
  });
});
