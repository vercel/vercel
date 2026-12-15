import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { getExitCodeForReason } from '../../../src/util/agent-output-constants';
import {
  isActionRequiredPayload,
  outputActionRequired,
  outputAgentError,
  argvHasNonInteractive,
  exitWithNonInteractiveError,
  buildCommandWithScope,
  buildCommandWithYes,
  buildCommandWithGlobalFlags,
  buildIntegrationCommandTailFromArgv,
  getGlobalFlagsFromArgv,
  getPreservedArgsForEnvAdd,
  getPreservedArgsForEnvPull,
  getPreservedArgsForEnvRm,
  getPreservedArgsForEnvUpdate,
  redactEnvValueArgs,
  buildEnvAddCommandWithPreservedArgs,
  buildEnvRmCommandWithPreservedArgs,
  buildEnvUpdateCommandWithPreservedArgs,
  enrichActionRequiredWithInvokingCommand,
  quoteSafeSuggestionPath,
  type ActionRequiredPayload,
} from '../../../src/util/agent-output';
import {
  APIError,
  InvalidToken,
  LinkRequiredError,
} from '../../../src/util/errors-ts';
import { getInvalidTokenRecovery } from '../../../src/util/error-recovery';
import type Client from '../../../src/util/client';

describe('isActionRequiredPayload', () => {
  it('returns true for valid ActionRequiredPayload', () => {
    const payload: ActionRequiredPayload = {
      status: 'action_required',
      message: 'Multiple teams available.',
      reason: 'missing_scope',
      choices: [{ id: 'team-1', name: 'Team One' }],
      next: [{ command: 'vercel link --scope team-1' }],
    };
    expect(isActionRequiredPayload(payload)).toBe(true);
  });

  it('returns true for minimal ActionRequiredPayload (only status and message)', () => {
    const payload = {
      status: 'action_required',
      message: 'Please choose a scope.',
    };
    expect(isActionRequiredPayload(payload)).toBe(true);
  });

  it('returns false for object with status "error"', () => {
    expect(
      isActionRequiredPayload({
        status: 'error',
        message: 'Something went wrong',
        reason: 'NOT_AUTHORIZED',
      })
    ).toBe(false);
  });

  it('returns false for object with status "linked"', () => {
    expect(
      isActionRequiredPayload({
        status: 'linked',
        org: {},
        project: {},
      })
    ).toBe(false);
  });

  it('returns false for null', () => {
    expect(isActionRequiredPayload(null)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(isActionRequiredPayload(undefined)).toBe(false);
  });

  it('returns false for number', () => {
    expect(isActionRequiredPayload(0)).toBe(false);
    expect(isActionRequiredPayload(1)).toBe(false);
  });

  it('returns false for string', () => {
    expect(isActionRequiredPayload('action_required')).toBe(false);
  });

  it('returns false for object without status', () => {
    expect(
      isActionRequiredPayload({
        message: 'Multiple teams available.',
      })
    ).toBe(false);
  });

  it('returns false for empty object', () => {
    expect(isActionRequiredPayload({})).toBe(false);
  });
});

describe('outputActionRequired', () => {
  const payload: ActionRequiredPayload = {
    status: 'action_required',
    message: 'Choose a scope.',
    reason: 'missing_scope',
  };
  let exitSpy: { mockRestore: () => void };

  beforeEach(() => {
    exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => {}) as () => never) as unknown as {
      mockRestore: () => void;
    };
  });

  afterEach(() => {
    exitSpy.mockRestore();
  });

  it('does nothing when client.nonInteractive is false', () => {
    const stdoutWrite = vi.fn();
    const client = {
      nonInteractive: false,
      stdout: { write: stdoutWrite },
      argv: ['/node', '/vc.js', 'deploy'],
    } as unknown as Client;

    outputActionRequired(client, payload);
    expect(stdoutWrite).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('logs JSON and exits with default code when client.nonInteractive is true', () => {
    const stdoutWrite = vi.fn();
    const client = {
      nonInteractive: true,
      stdout: { write: stdoutWrite },
      argv: ['/node', '/vc.js', 'deploy'],
    } as unknown as Client;

    outputActionRequired(client, payload);
    expect(stdoutWrite).toHaveBeenCalledTimes(1);
    const written = String(stdoutWrite.mock.calls[0][0]);
    const parsed = JSON.parse(written);
    expect(parsed.status).toBe('action_required');
    expect(parsed.message).toBe(payload.message);

    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('logs JSON when argv includes --non-interactive even if client.nonInteractive is false', () => {
    const stdoutWrite = vi.fn();
    const client = {
      nonInteractive: false,
      stdout: { write: stdoutWrite },
      argv: ['/node', '/vc.js', 'deploy', '--non-interactive'],
    } as unknown as Client;

    outputActionRequired(client, payload);
    expect(stdoutWrite).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(stdoutWrite.mock.calls[0][0])).status).toBe(
      'action_required'
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('exits with custom exitCode when provided', () => {
    const stdoutWrite = vi.fn();
    const client = {
      nonInteractive: true,
      stdout: { write: stdoutWrite },
      argv: ['/node', '/vc.js', 'deploy'],
    } as unknown as Client;

    outputActionRequired(client, payload, 2);
    expect(exitSpy).toHaveBeenCalledWith(2);
  });
});

describe('outputAgentError', () => {
  const errorPayload = {
    status: 'error' as const,
    reason: 'test_reason',
    message: 'Something went wrong',
  };

  let exitSpy: { mockRestore: () => void };

  beforeEach(() => {
    exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => {}) as () => never) as unknown as {
      mockRestore: () => void;
    };
  });

  afterEach(() => {
    exitSpy.mockRestore();
  });

  it('does nothing when client.nonInteractive is false', () => {
    const stdoutWrite = vi.fn();
    const client = {
      nonInteractive: false,
      stdout: { write: stdoutWrite },
    } as unknown as Client;

    outputAgentError(client, errorPayload);
    expect(stdoutWrite).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('writes JSON and exits when client.nonInteractive is true', () => {
    const stdoutWrite = vi.fn();
    const client = {
      nonInteractive: true,
      stdout: { write: stdoutWrite },
    } as unknown as Client;

    outputAgentError(client, errorPayload, 3);
    expect(stdoutWrite).toHaveBeenCalledTimes(1);
    const written = String(stdoutWrite.mock.calls[0][0]);
    const parsed = JSON.parse(written);
    expect(parsed.status).toBe('error');
    expect(parsed.reason).toBe('test_reason');
    expect(parsed.message).toBe('Something went wrong');
    expect(exitSpy).toHaveBeenCalledWith(3);
  });

  it.each([
    ['invalid_arguments', 2],
    ['missing_arguments', 2],
    ['unknown_command', 2],
    ['api_error', 1],
    ['not_found', 1],
    ['test_reason', 1],
  ])('exits by default with the code for the %s reason', (reason, code) => {
    const client = {
      nonInteractive: true,
      stdout: { write: vi.fn() },
    } as unknown as Client;

    outputAgentError(client, { ...errorPayload, reason });
    expect(exitSpy).toHaveBeenCalledWith(code);
  });

  it.each([
    true,
    false,
  ])('includes feedback only for agents (isAgent=%s)', isAgent => {
    const stdoutWrite = vi.fn();
    const client = {
      isAgent,
      nonInteractive: true,
      stdout: { write: stdoutWrite },
    } as unknown as Client;

    outputAgentError(client, errorPayload);

    expect(stdoutWrite).toHaveBeenCalledTimes(1);
    const written = JSON.parse(stdoutWrite.mock.calls[0][0] as string);
    expect(written).toMatchObject(errorPayload);
    if (isAgent) {
      expect(written.feedback).toEqual({
        message:
          "Please send one brief feedback report about this error while helping the user resolve it. Don't delay the user's request for feedback.",
        command:
          "Run the 'vercel feedback --help' command to see how to report feedback. Make sure all feedback, including text copied from errors or logs, excludes personal data, account identifiers (e.g., usernames, team IDs, project names), and secrets (e.g., API keys, tokens, env values, credentials).",
      });
    } else {
      expect(written).not.toHaveProperty('feedback');
    }
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('leaves out feedback for login_required errors', () => {
    const stdoutWrite = vi.fn();
    const client = {
      isAgent: true,
      nonInteractive: true,
      stdout: { write: stdoutWrite },
    } as unknown as Client;

    outputAgentError(client, { ...errorPayload, reason: 'login_required' });

    const written = JSON.parse(stdoutWrite.mock.calls[0][0] as string);
    expect(written.reason).toBe('login_required');
    expect(written).not.toHaveProperty('feedback');
  });
});

describe('getExitCodeForReason', () => {
  it('returns 2 for usage errors and 1 for every other failure', () => {
    expect(getExitCodeForReason('invalid_arguments')).toBe(2);
    expect(getExitCodeForReason('missing_name')).toBe(2);
    expect(getExitCodeForReason('login_required')).toBe(1);
    expect(getExitCodeForReason('invalid_cron_expression')).toBe(1);
    expect(getExitCodeForReason(undefined)).toBe(1);
  });
});

describe('buildCommandWithYes', () => {
  it('appends --yes when argv has no --yes', () => {
    const argv = ['/node', '/vc.js', 'deploy', '--cwd=/path'];
    expect(buildCommandWithYes(argv)).toBe('vercel deploy --cwd=/path --yes');
  });

  it('keeps existing --yes when present', () => {
    const argv = ['/node', '/vc.js', 'deploy', '--yes'];
    expect(buildCommandWithYes(argv)).toBe('vercel deploy --yes');
  });

  it('keeps existing -y when present', () => {
    const argv = ['/node', '/vc.js', 'deploy', '-y'];
    expect(buildCommandWithYes(argv)).toBe('vercel deploy -y');
  });

  it('removes --token from suggested command', () => {
    const argv = ['/node', '/vc.js', 'deploy', '--token', 'secret-token'];
    expect(buildCommandWithYes(argv)).toBe('vercel deploy --yes');
  });

  it('removes bare --token value even when it starts with a dash', () => {
    const argv = ['/node', '/vc.js', 'deploy', '--token', '-secret-token'];
    expect(buildCommandWithYes(argv)).toBe('vercel deploy --yes');
  });

  it('removes --token=<value> from suggested command', () => {
    const argv = ['/node', '/vc.js', 'deploy', '--token=secret-token'];
    expect(buildCommandWithYes(argv)).toBe('vercel deploy --yes');
  });

  it('removes tokens and Environment Variable values from combined short flags', () => {
    const argv = [
      '/node',
      '/vc.js',
      'deploy',
      '-dt',
      'secret-token',
      '-pe',
      'API_KEY=secret',
    ];
    expect(buildCommandWithYes(argv)).toBe(
      "vercel deploy -d -pe 'API_KEY=<VALUE>' --yes"
    );
  });

  it('quotes arguments a shell would expand or split', () => {
    const argv = [
      '/node',
      '/vc.js',
      'drains',
      'update',
      'drn_1',
      '--url',
      'https://example.com/drain?a=1&b=2',
      '--name',
      "acme's logs",
    ];
    expect(buildCommandWithYes(argv)).toBe(
      "vercel drains update drn_1 --url 'https://example.com/drain?a=1&b=2' --name 'acme'\\''s logs' --yes"
    );
  });

  it('quotes an inline option whose value the shell would read as syntax', () => {
    const argv = [
      '/node',
      '/vc.js',
      'drains',
      'update',
      'drn_1',
      '--url=https://example.com/drain?a=1&b=2',
    ];
    expect(buildCommandWithYes(argv)).toBe(
      "vercel drains update drn_1 '--url=https://example.com/drain?a=1&b=2' --yes"
    );
  });

  it('leaves a quoted --value placeholder unquoted and quotes an inline <scope>', () => {
    const argv = [
      '/node',
      '/vc.js',
      'env',
      'update',
      'API_KEY',
      '--value="<value>"',
      '--scope=<scope>',
    ];

    expect(buildCommandWithYes(argv)).toBe(
      'vercel env update API_KEY --value="<value>" \'--scope=<scope>\' --yes'
    );
  });

  it('prints a placeholder for the value of --value', () => {
    const argv = ['/node', '/vc.js', 'dns', 'update', 'rec', '--value', 'a;b'];
    expect(buildCommandWithYes(argv)).toBe(
      'vercel dns update rec --value "<value>" --yes'
    );
  });

  // The quoting tests use `--name`, an option that stays as written.
  it('quotes a value the shell would read as syntax', () => {
    const argv = ['/node', '/vc.js', 'dns', 'update', 'rec', '--name', 'a;b'];
    expect(buildCommandWithYes(argv)).toBe(
      "vercel dns update rec --name 'a;b' --yes"
    );
  });

  it('quotes a value that starts with =', () => {
    const argv = ['/node', '/vc.js', 'dns', 'update', 'rec', '--name', '=rm'];
    expect(buildCommandWithYes(argv)).toBe(
      "vercel dns update rec --name '=rm' --yes"
    );
  });

  it('leaves fill-in placeholders as written', () => {
    const argv = ['/node', '/vc.js', 'link', '--scope', '<scope>'];
    expect(buildCommandWithYes(argv)).toBe('vercel link --scope <scope> --yes');
    const update = ['/node', '/vc.js', 'env', 'update', 'K', '--value', 's'];
    expect(buildCommandWithYes(redactEnvValueArgs(update))).toBe(
      'vercel env update K --value "<value>" --yes'
    );
  });

  it('leaves the drain URL placeholder as written', () => {
    const update = ['/node', '/vc.js', 'drains', 'update', 'drn_1'];
    expect(buildCommandWithYes([...update, '--url', '"<url>"'])).toBe(
      'vercel drains update drn_1 --url "<url>" --yes'
    );
    expect(buildCommandWithYes([...update, '--url="<url>"'])).toBe(
      'vercel drains update drn_1 --url="<url>" --yes'
    );
    expect(buildCommandWithYes([...update, '--url', '"<url>";id'])).toBe(
      `vercel drains update drn_1 --url '"<url>";id' --yes`
    );
  });

  it('quotes a value that only resembles a placeholder', () => {
    const argv = ['/node', '/vc.js', 'link', '--scope', '<a|b>'];
    expect(buildCommandWithYes(argv)).toBe("vercel link --scope '<a|b>' --yes");
  });

  describe('Windows paths', () => {
    const originalPlatform = process.platform;
    const path = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\app';
    const setPlatform = (value: string) =>
      Object.defineProperty(process, 'platform', { value });

    afterEach(() => {
      setPlatform(originalPlatform);
    });

    it('leaves a Windows path as written on Windows', () => {
      setPlatform('win32');
      const argv = ['/node', '/vc.js', 'deploy', '--cwd', path];
      expect(buildCommandWithYes(argv)).toBe(
        `vercel deploy --cwd ${path} --yes`
      );
    });

    it('still quotes shell syntax and a leading ~ on Windows', () => {
      setPlatform('win32');
      const argv = ['/node', '/vc.js', 'deploy', '--cwd', 'C:\\a;b', '~x'];
      expect(buildCommandWithYes(argv)).toBe(
        "vercel deploy --cwd 'C:\\a;b' '~x' --yes"
      );
    });

    it('quotes a path with a backslash on other platforms', () => {
      setPlatform('linux');
      const argv = ['/node', '/vc.js', 'deploy', '--cwd', path];
      expect(buildCommandWithYes(argv)).toBe(
        `vercel deploy --cwd '${path}' --yes`
      );
    });
  });
});

describe('redactEnvValueArgs', () => {
  it('redacts separated and inline Environment Variable values', () => {
    expect(
      redactEnvValueArgs(['env', 'update', 'API_KEY', '--value', 'secret'])
    ).toEqual(['env', 'update', 'API_KEY', '--value', '"<value>"']);
    expect(
      redactEnvValueArgs(['env', 'update', 'API_KEY', '--value=secret'])
    ).toEqual(['env', 'update', 'API_KEY', '--value="<value>"']);
  });
});

describe('buildCommandWithScope', () => {
  it('appends --scope when argv has no scope', () => {
    const argv = ['/node', '/vc.js', 'deploy', '--yes'];
    expect(buildCommandWithScope(argv, 'my-team')).toBe(
      'vercel deploy --yes --scope my-team'
    );
  });

  it('replaces existing --scope with the given slug', () => {
    const argv = ['/node', '/vc.js', 'deploy', '--scope', 'old-team'];
    expect(buildCommandWithScope(argv, 'new-team')).toBe(
      'vercel deploy --scope new-team'
    );
  });

  it('replaces --team with --scope', () => {
    const argv = ['/node', '/vc.js', 'pull', '--team', 'old-team'];
    expect(buildCommandWithScope(argv, 'new-team')).toBe(
      'vercel pull --scope new-team'
    );
  });

  it('replaces --scope=value (equals-separated) with --scope', () => {
    const argv = ['/node', '/vc.js', 'deploy', '--scope=old-team'];
    expect(buildCommandWithScope(argv, 'new-team')).toBe(
      'vercel deploy --scope new-team'
    );
  });

  it('replaces --team=value (equals-separated) with --scope', () => {
    const argv = ['/node', '/vc.js', 'pull', '--team=old-team'];
    expect(buildCommandWithScope(argv, 'new-team')).toBe(
      'vercel pull --scope new-team'
    );
  });

  it('replaces -S shorthand with --scope', () => {
    const argv = ['/node', '/vc.js', 'deploy', '-S', 'old-team'];
    expect(buildCommandWithScope(argv, 'new-team')).toBe(
      'vercel deploy --scope new-team'
    );
  });

  it('replaces -T shorthand with --scope', () => {
    const argv = ['/node', '/vc.js', 'deploy', '-T', 'old-team'];
    expect(buildCommandWithScope(argv, 'new-team')).toBe(
      'vercel deploy --scope new-team'
    );
  });

  it('strips token flags before adding scope', () => {
    const argv = [
      '/node',
      '/vc.js',
      'deploy',
      '--token',
      'secret-token',
      '--yes',
    ];
    expect(buildCommandWithScope(argv, 'new-team')).toBe(
      'vercel deploy --yes --scope new-team'
    );
  });

  it('strips shorthand token value when it starts with a dash', () => {
    const argv = ['/node', '/vc.js', 'deploy', '-t', '-secret-token', '--yes'];
    expect(buildCommandWithScope(argv, 'new-team')).toBe(
      'vercel deploy --yes --scope new-team'
    );
  });

  it('replaces an Environment Variable value before adding scope', () => {
    const argv = [
      '/node',
      '/vc.js',
      'env',
      'add',
      'API_KEY',
      '--value',
      'secret-value',
      '--yes',
    ];
    expect(buildCommandWithScope(argv, 'new-team')).toBe(
      'vercel env add API_KEY --value "<value>" --yes --scope new-team'
    );
  });
});

describe('enrichActionRequiredWithInvokingCommand', () => {
  it('adds link and invoking command with scope for each choice', () => {
    const payload: ActionRequiredPayload = {
      status: 'action_required',
      message: 'Choose scope.',
      reason: 'missing_scope',
      choices: [
        { id: 'team_1', name: 'team-a' },
        { id: 'team_2', name: 'team-b' },
      ],
      next: [],
    };
    const argv = ['/node', '/vc.js', 'deploy'];
    const out = enrichActionRequiredWithInvokingCommand(payload, argv);
    expect(out.next).toHaveLength(4);
    expect(out.next![0]).toEqual({
      command: 'vercel link --scope team-a',
      when: 'Link first (then run any command without --scope)',
    });
    expect(out.next![1].command).toBe('vercel deploy --scope team-a');
    expect(out.next![1].when).toBe('Run this command with scope (no link)');
    expect(out.next![2].command).toBe('vercel link --scope team-b');
    expect(out.next![3].command).toBe('vercel deploy --scope team-b');
  });

  it('does not treat non-scope choices as team slugs', () => {
    const payload: ActionRequiredPayload = {
      status: 'action_required',
      reason: 'public_prefix_requires_type',
      message: 'Choose how to store this variable.',
      choices: [
        { id: 'private', name: 'Keep private' },
        { id: 'public', name: 'Expose publicly' },
      ],
      next: [
        { command: 'vercel env add SAFE_NAME production --type secret' },
        { command: 'vercel env add NEXT_PUBLIC_NAME production --type config' },
      ],
    };

    const out = enrichActionRequiredWithInvokingCommand(payload, [
      '/node',
      '/vc.js',
      'env',
      'add',
      'NEXT_PUBLIC_NAME',
      'production',
    ]);

    expect(out).toBe(payload);
    expect(out.next).toEqual(payload.next);
  });

  it('preserves --project and other flags in link command when present in argv', () => {
    const payload: ActionRequiredPayload = {
      status: 'action_required',
      message: 'Choose scope.',
      reason: 'missing_scope',
      choices: [{ id: 'team_1', name: 'team-a' }],
      next: [],
    };
    const argv = ['/node', '/vc.js', 'link', '--project', 'my-app'];
    const out = enrichActionRequiredWithInvokingCommand(payload, argv);
    expect(out.next).toHaveLength(2);
    expect(out.next![0].command).toBe(
      'vercel link --project my-app --scope team-a'
    );
    expect(out.next![1].command).toBe(
      'vercel link --project my-app --scope team-a'
    );
  });

  it("links without the invoking command's subcommand or arguments", () => {
    const payload: ActionRequiredPayload = {
      status: 'action_required',
      message: 'Choose scope.',
      reason: 'missing_scope',
      choices: [{ id: 'team_1', name: 'team-a' }],
      next: [],
    };
    const argv = [
      '/node',
      '/vc.js',
      'domains',
      'add',
      'example.com',
      '--cwd',
      '/app',
    ];
    const out = enrichActionRequiredWithInvokingCommand(payload, argv);
    expect(out.next![0].command).toBe('vercel link --cwd /app --scope team-a');
    expect(out.next![1].command).toBe(
      'vercel domains add example.com --cwd /app --scope team-a'
    );
  });

  it('returns payload unchanged when no choices', () => {
    const payload: ActionRequiredPayload = {
      status: 'action_required',
      message: 'Something.',
      next: [{ command: 'vercel login' }],
    };
    const out = enrichActionRequiredWithInvokingCommand(payload, []);
    expect(out).toBe(payload);
    expect(out.next).toHaveLength(1);
  });
});

describe('outputAgentError', () => {
  it('writes JSON including hint to stdout and exits when nonInteractive', () => {
    const stdoutWrite = vi.fn();
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    const client = {
      nonInteractive: true,
      stdout: { write: stdoutWrite },
    } as unknown as Client;
    outputAgentError(client, {
      status: 'error',
      reason: 'no_credentials',
      message: 'No credentials.',
      userActionRequired: true,
      hint: 'Use --token or VERCEL_TOKEN.',
      next: [{ command: 'vercel login', when: 'TTY only' }],
    });

    expect(stdoutWrite).toHaveBeenCalledTimes(1);
    const written = JSON.parse(stdoutWrite.mock.calls[0][0] as string);
    expect(written.status).toBe('error');
    expect(written.reason).toBe('no_credentials');
    expect(written.userActionRequired).toBe(true);
    expect(written.hint).toBe('Use --token or VERCEL_TOKEN.');
    expect(written.next).toHaveLength(1);
    expect(exitSpy).toHaveBeenCalledWith(1);

    exitSpy.mockRestore();
  });
});

describe('argvHasNonInteractive', () => {
  it('detects --non-interactive', () => {
    expect(argvHasNonInteractive(['node', 'vc.js', 'project', 'ls'])).toBe(
      false
    );
    expect(
      argvHasNonInteractive([
        'node',
        'vc.js',
        'project',
        'ls',
        '--non-interactive',
      ])
    ).toBe(true);
    expect(
      argvHasNonInteractive([
        'node',
        'vc.js',
        '--non-interactive=false',
        'project',
        'ls',
      ])
    ).toBe(false);
  });
});

describe('getGlobalFlagsFromArgv', () => {
  it.each([
    [
      ['--config', 'custom.json'],
      ['--config', 'custom.json'],
    ],
    [['--config=custom.json'], ['--config=custom.json']],
  ])('preserves config arguments %#', (configArgs, expected) => {
    expect(
      getGlobalFlagsFromArgv(['node', 'vc.js', 'deploy', ...configArgs])
    ).toEqual(expected);
  });

  it('does not treat the subcommand after --non-interactive as a flag value', () => {
    const argv = [
      'node',
      'vc.js',
      '--cwd',
      '/tmp/p',
      '--non-interactive',
      'integration',
      'remove',
      'neon',
      '--yes',
    ];
    expect(getGlobalFlagsFromArgv(argv)).toEqual([
      '--cwd',
      '/tmp/p',
      '--non-interactive',
      '--yes',
    ]);
  });
});

describe('env suggestion argument preservation', () => {
  it('does not mistake a global option value for the env command', () => {
    const argv = [
      'node',
      'vc.js',
      '--scope',
      'env',
      'env',
      'add',
      'API_KEY',
      'preview',
      '--value',
      'secret',
      '--yes',
    ];

    expect(getPreservedArgsForEnvAdd(argv)).toEqual([
      '--value',
      '"<value>"',
      '--yes',
    ]);
    expect(
      buildEnvAddCommandWithPreservedArgs(
        argv,
        'env add API_KEY preview --value <value> --yes'
      )
    ).toBe('vercel env add API_KEY preview --value <value> --yes');
  });

  it.each([
    {
      name: 'add',
      getPreserved: getPreservedArgsForEnvAdd,
      argv: [
        'env',
        'add',
        '--project',
        'payments-api',
        'API_KEY',
        'preview',
        'feature',
        '--value',
        'next-value',
        '--yes',
      ],
      expected: ['--project', 'payments-api', '--value', '"<value>"', '--yes'],
    },
    {
      name: 'pull',
      getPreserved: getPreservedArgsForEnvPull,
      argv: [
        'env',
        'pull',
        '--project',
        'payments-api',
        '.env.test',
        '--environment',
        'preview',
        '--git-branch',
        'feature',
        '--id',
        'dpl_123',
        '--yes',
      ],
      expected: [
        '--project',
        'payments-api',
        '--environment',
        'preview',
        '--git-branch',
        'feature',
        '--id',
        'dpl_123',
        '--yes',
      ],
    },
    {
      name: 'remove alias',
      getPreserved: getPreservedArgsForEnvRm,
      argv: [
        'env',
        'remove',
        '--project',
        'payments-api',
        'API_KEY',
        'preview',
        'feature',
        '--yes',
      ],
      expected: ['--project', 'payments-api', '--yes'],
    },
    {
      name: 'update',
      getPreserved: getPreservedArgsForEnvUpdate,
      argv: [
        'env',
        'update',
        '--project=payments-api',
        'API_KEY',
        'preview',
        'feature',
        '--value=next-value',
        '--yes',
      ],
      expected: ['--project=payments-api', '--value="<value>"', '--yes'],
    },
  ])('preserves $name flags regardless of positional order', testCase => {
    expect(testCase.getPreserved(['node', 'vc.js', ...testCase.argv])).toEqual(
      testCase.expected
    );
  });

  it.each([
    {
      name: 'add',
      build: buildEnvAddCommandWithPreservedArgs,
      argv: [
        'env',
        'add',
        '--project',
        'payments-api',
        'API_KEY',
        'preview',
        '--value',
        'old-value',
        '--yes',
      ],
      template: 'env add <name> preview --value <value> --yes',
    },
    {
      name: 'remove',
      build: buildEnvRmCommandWithPreservedArgs,
      argv: [
        'env',
        'remove',
        '--project',
        'payments-api',
        'API_KEY',
        'preview',
        '--yes',
      ],
      template: 'env rm <name> preview --yes',
    },
    {
      name: 'update',
      build: buildEnvUpdateCommandWithPreservedArgs,
      argv: [
        'env',
        'update',
        '--project',
        'payments-api',
        'API_KEY',
        'preview',
        '--value',
        'old-value',
        '--yes',
      ],
      template: 'env update <name> preview --value <value> --yes',
    },
  ])('deduplicates flags already present in $name templates', testCase => {
    expect(
      testCase.build(['node', 'vc.js', ...testCase.argv], testCase.template)
    ).toBe(`vercel ${testCase.template} --project payments-api`);
  });

  it.each([
    ['add', buildEnvAddCommandWithPreservedArgs, 'add'],
    ['remove', buildEnvRmCommandWithPreservedArgs, 'remove'],
    ['update', buildEnvUpdateCommandWithPreservedArgs, 'update'],
  ] as const)('shell-quotes preserved values in %s suggestions', (_name, build, subcommand) => {
    const argv = [
      'node',
      'vc.js',
      'env',
      subcommand,
      'API_KEY',
      'preview',
      '--cwd',
      '/tmp/project $(touch unsafe)',
    ];

    expect(build(argv, 'env add API_KEY preview')).toBe(
      "vercel env add API_KEY preview --cwd '/tmp/project $(touch unsafe)'"
    );
  });
});

describe('buildCommandWithGlobalFlags', () => {
  it('prepends globals without swallowing the integration subcommand', () => {
    const argv = [
      'node',
      'vc.js',
      '--cwd',
      '/tmp/p',
      '--non-interactive',
      'integration',
      'remove',
      'neon',
      '--yes',
    ];
    expect(
      buildCommandWithGlobalFlags(
        argv,
        'integration resource remove r1 --disconnect-all --yes',
        'vercel',
        { prependGlobalFlags: true, excludeFlags: ['--yes', '-y'] }
      )
    ).toBe(
      'vercel --cwd /tmp/p --non-interactive integration resource remove r1 --disconnect-all --yes'
    );
  });

  it('does not append a global flag the template already carries', () => {
    const argv = ['node', 'vc.js', 'deploy', '--scope', 'vercel', '--yes'];
    expect(
      buildCommandWithGlobalFlags(
        argv,
        'deploy --project my-app --scope <team-slug> --yes'
      )
    ).toBe('vercel deploy --project my-app --scope <team-slug> --yes');
  });

  it('dedupes shorthand and long form of the same global flag', () => {
    const argv = ['node', 'vc.js', 'deploy', '-S', 'vercel'];
    expect(
      buildCommandWithGlobalFlags(argv, 'deploy --scope <team-slug>')
    ).toBe('vercel deploy --scope <team-slug>');
  });

  it('still appends globals absent from the template', () => {
    const argv = ['node', 'vc.js', 'deploy', '--scope', 'vercel', '--yes'];
    expect(buildCommandWithGlobalFlags(argv, 'link')).toBe(
      'vercel link --scope vercel --yes'
    );
  });

  it('quotes a global flag value the shell would split', () => {
    const argv = ['node', 'vc.js', 'deploy', '--cwd', '/tmp/my project'];
    expect(buildCommandWithGlobalFlags(argv, 'deploy')).toBe(
      "vercel deploy --cwd '/tmp/my project'"
    );
  });

  it.each([
    [['--project', 'payments-api'], '--project payments-api'],
    [['--project=payments-api'], '--project=payments-api'],
  ])('optionally preserves an explicit project selector', (project, expected) => {
    const argv = [
      'node',
      'vc.js',
      'routes',
      'list',
      '--cwd',
      '/tmp/project',
      ...project,
    ];

    expect(
      buildCommandWithGlobalFlags(argv, 'routes list', undefined, {
        globalFlags: 'all',
        preserveProject: true,
      })
    ).toBe(`vercel routes list --cwd /tmp/project ${expected}`);
  });

  // Run: vercel flags cleanup my-flag --project pinned --api <url> --token <value>
  // The project selector is read on its own, not off the end of the global
  // flags, so `--token VERCEL_TOKEN` can't take its place.
  it.each([
    {
      label: 'default globals, which leave out --api',
      globalFlags: undefined,
      expected:
        'vercel flags cleanup my-flag --vercel-agent --force --project pinned',
    },
    {
      label: "globalFlags: 'all', which keeps --api and so names the token",
      globalFlags: 'all' as const,
      expected:
        'vercel flags cleanup my-flag --vercel-agent --force --api https://alt.example --token VERCEL_TOKEN --project pinned',
    },
  ])('keeps --project after --api and --token ($label)', ({
    globalFlags,
    expected,
  }) => {
    const argv = [
      'node',
      'vc.js',
      'flags',
      'cleanup',
      'my-flag',
      '--project',
      'pinned',
      '--api',
      'https://alt.example',
      '--token',
      'secret-token',
    ];

    expect(
      buildCommandWithGlobalFlags(
        argv,
        'flags cleanup my-flag --vercel-agent --force',
        undefined,
        { globalFlags, preserveProject: true }
      )
    ).toBe(expected);
  });

  it.runIf(process.platform === 'win32')(
    'keeps a Windows path in a preserved global flag verbatim',
    () => {
      const argv = [
        'node',
        'vc.js',
        'routes',
        'list',
        '--cwd',
        'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\tmp-1\\2',
      ];

      expect(
        buildCommandWithGlobalFlags(argv, 'routes list', undefined, {
          globalFlags: 'all',
          preserveProject: true,
        })
      ).toBe(
        'vercel routes list --cwd C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\tmp-1\\2'
      );
    }
  );

  it.runIf(process.platform !== 'win32')(
    'quotes a preserved global flag whose value contains a backslash',
    () => {
      const argv = [
        'node',
        'vc.js',
        'routes',
        'list',
        '--cwd',
        '\\.\\./secret',
      ];

      expect(
        buildCommandWithGlobalFlags(argv, 'routes list', undefined, {
          globalFlags: 'all',
          preserveProject: true,
        })
      ).toBe(`vercel routes list --cwd '\\.\\./secret'`);
    }
  );

  it('keeps a preserved global flag with shell metacharacters as one argument', () => {
    const argv = [
      'node',
      'vc.js',
      'routes',
      'list',
      '--cwd',
      '/tmp/$(id)',
      '--project=a;b',
    ];

    expect(
      buildCommandWithGlobalFlags(argv, 'routes list', undefined, {
        globalFlags: 'all',
        preserveProject: true,
      })
    ).toBe(`vercel routes list --cwd '/tmp/$(id)' '--project=a;b'`);
  });

  it('does not preserve authentication or child-command project options', () => {
    const argv = [
      'node',
      'vc.js',
      'env',
      'run',
      '--cwd',
      '/tmp/project',
      '--token',
      'secret',
      '--',
      '--project',
      'child-project',
    ];

    expect(
      buildCommandWithGlobalFlags(argv, 'env run', undefined, {
        globalFlags: 'all',
        preserveProject: true,
      })
    ).toBe('vercel env run --cwd /tmp/project');
  });
});

describe('getInvalidTokenRecovery', () => {
  const create = 'Create a token at https://vercel.com/account/tokens.';

  it.each([
    [
      'saved login',
      undefined,
      `Run \`vercel login\`. It prints a URL and a code. A person opens the URL to approve the login. Or set VERCEL_TOKEN or pass --token with a valid token, then retry. ${create}`,
    ],
    [
      '--token',
      'flag',
      `Pass a valid token with --token, or set VERCEL_TOKEN, then retry. ${create}`,
    ],
    [
      'VERCEL_TOKEN',
      'env',
      `Replace the token in VERCEL_TOKEN with a valid one, or unset it to use the saved login, then retry. ${create}`,
    ],
  ] as const)('gives the recovery for a token from %s', (_label, tokenSource, hint) => {
    const client = { authConfig: { tokenSource } } as unknown as Client;
    expect(getInvalidTokenRecovery(client)).toEqual({
      hint,
      retryable: false,
      userActionRequired: true,
    });
  });
});

describe('exitWithNonInteractiveError', () => {
  function invalidTokenClient(tokenSource?: 'flag' | 'env') {
    const chunks: string[] = [];
    const client = {
      isAgent: true,
      nonInteractive: true,
      argv: ['node', 'vc.js', 'project', 'inspect'],
      stdout: {
        write: (s: string) => {
          chunks.push(s);
          return true;
        },
      },
      authConfig: { tokenSource },
    } as unknown as Client;
    return { client, payload: () => JSON.parse(chunks.join('').trim()) };
  }

  it.each([
    ['saved login', undefined],
    ['--token', 'flag'],
    ['VERCEL_TOKEN', 'env'],
  ] as const)('emits login_required for InvalidToken from %s', (_label, source) => {
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as () => never);
    const { client, payload } = invalidTokenClient(source);

    expect(() =>
      exitWithNonInteractiveError(client, new InvalidToken(source), 1, {
        variant: 'inspect',
      })
    ).toThrow('exit:1');
    const result = payload();
    expect(result).toMatchObject({
      status: 'error',
      reason: 'login_required',
      retryable: false,
      userActionRequired: true,
    });
    expect(result.hint).toBe(getInvalidTokenRecovery(client).hint);
    expect(result.hint).not.toContain('team owner');
    expect(result.hint).not.toContain('interactive terminal');
    expect(result).not.toHaveProperty('feedback');
    if (source === undefined) {
      expect(result.next).toEqual([
        {
          command: 'vercel login',
          when: 'To sign in again; a person approves it in a browser',
        },
      ]);
    } else {
      expect(result.next).toBeUndefined();
    }

    vi.restoreAllMocks();
  });

  it.each([
    [403, { invalidToken: true }],
    [401, { missingToken: true }],
  ])('emits login_required for a %i API error flagged as a bad token', async (status, flags) => {
    const { Response } = await import('../../../src/util/fetch-primitives');
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as () => never);
    const { client, payload } = invalidTokenClient();
    const err = new APIError('Not authorized', new Response('', { status }), {
      code: 'forbidden',
      ...flags,
    });

    expect(() => exitWithNonInteractiveError(client, err, 1)).toThrow('exit:1');
    const result = payload();
    expect(result.reason).toBe('login_required');
    expect(result.hint).toContain('VERCEL_TOKEN');
    expect(result.hint).not.toContain('team owner');

    vi.restoreAllMocks();
  });

  it('keeps the team access hint for a 403 that is not a bad token', async () => {
    const { Response } = await import('../../../src/util/fetch-primitives');
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as () => never);
    const { client, payload } = invalidTokenClient();
    const err = new APIError(
      'Not authorized',
      new Response('', { status: 403 }),
      { code: 'forbidden' }
    );

    expect(() => exitWithNonInteractiveError(client, err, 1)).toThrow('exit:1');
    const result = payload();
    expect(result.reason).toBe('forbidden');
    expect(result.hint).toContain('team owner');

    vi.restoreAllMocks();
  });

  it('emits JSON when argv includes --non-interactive even if client.nonInteractive is false', async () => {
    const { Response } = await import('../../../src/util/fetch-primitives');
    const res = new Response(
      JSON.stringify({
        error: { code: 'not_found', message: 'Project not found.' },
      }),
      { status: 404 }
    );
    const err = new APIError('Project not found.', res);

    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as () => never);

    const chunks: string[] = [];
    const stdout = {
      write: (s: string) => {
        chunks.push(s);
        return true;
      },
    };

    const client = {
      nonInteractive: false,
      argv: ['node', 'vc.js', 'project', 'members', '--non-interactive'],
      stdout,
    } as unknown as Client;

    expect(() => exitWithNonInteractiveError(client, err, 1)).toThrow('exit:1');
    const payload = JSON.parse(chunks.join('').trim());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'project_not_found',
      message: 'Project not found.',
    });

    vi.restoreAllMocks();
  });

  it('emits link_required JSON for LinkRequiredError', () => {
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as () => never);

    const chunks: string[] = [];
    const stdout = {
      write: (s: string) => {
        chunks.push(s);
        return true;
      },
    };

    const client = {
      nonInteractive: true,
      argv: ['node', 'vc.js', 'project', 'members', '--non-interactive'],
      stdout,
    } as unknown as Client;

    expect(() =>
      exitWithNonInteractiveError(client, new LinkRequiredError(), 1, {
        variant: 'members',
      })
    ).toThrow('exit:1');
    const payload = JSON.parse(chunks.join('').trim());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'link_required',
    });

    vi.restoreAllMocks();
  });

  it('includes action and resource from a 403 APIError', async () => {
    const { Response } = await import('../../../src/util/fetch-primitives');
    const res = new Response(
      JSON.stringify({
        error: {
          code: 'forbidden',
          message: "You don't have permission to read the project.",
          action: 'read',
          resource: 'project',
        },
      }),
      { status: 403 }
    );
    const err = new APIError(
      "You don't have permission to read the project.",
      res,
      { action: 'read', resource: 'project' }
    );

    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as () => never);

    const chunks: string[] = [];
    const stdout = {
      write: (s: string) => {
        chunks.push(s);
        return true;
      },
    };

    const client = {
      nonInteractive: true,
      argv: ['node', 'vc.js', 'project', 'members', '--non-interactive'],
      stdout,
    } as unknown as Client;

    expect(() => exitWithNonInteractiveError(client, err, 1)).toThrow('exit:1');
    const payload = JSON.parse(chunks.join('').trim());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'forbidden',
      message: "You don't have permission to read the project.",
      action: 'read',
      resource: 'project',
    });

    vi.restoreAllMocks();
  });

  it('omits action and resource from a 404 APIError', async () => {
    const { Response } = await import('../../../src/util/fetch-primitives');
    const res = new Response(
      JSON.stringify({
        error: { code: 'not_found', message: 'Not found.' },
      }),
      { status: 404 }
    );
    const err = new APIError('Not found.', res);

    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as () => never);

    const chunks: string[] = [];
    const stdout = {
      write: (s: string) => {
        chunks.push(s);
        return true;
      },
    };

    const client = {
      nonInteractive: true,
      argv: ['node', 'vc.js', 'project', 'members', '--non-interactive'],
      stdout,
    } as unknown as Client;

    expect(() => exitWithNonInteractiveError(client, err, 1)).toThrow('exit:1');
    const payload = JSON.parse(chunks.join('').trim());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'project_not_found',
      message: 'Not found.',
    });
    expect(payload).not.toHaveProperty('action');
    expect(payload).not.toHaveProperty('resource');

    vi.restoreAllMocks();
  });
});

describe('buildIntegrationCommandTailFromArgv', () => {
  it('quotes a tail token the shell would split', () => {
    const argv = ['node', 'vc.js', 'integration', 'add', 'a b'];
    expect(buildIntegrationCommandTailFromArgv(argv)).toBe(
      "integration add 'a b'"
    );
  });
});

describe('quoteSafeSuggestionPath', () => {
  it('leaves plain paths unquoted and single-quotes metacharacters on POSIX', () => {
    expect(quoteSafeSuggestionPath('./app', 'darwin')).toBe('./app');
    expect(quoteSafeSuggestionPath('./my app', 'linux')).toBe("'./my app'");
    expect(quoteSafeSuggestionPath('./app&calc', 'linux')).toBe("'./app&calc'");
    expect(quoteSafeSuggestionPath('./app\ncalc', 'linux')).toBeUndefined();
  });

  it('leaves plain Windows paths unquoted and double-quotes spaces', () => {
    expect(quoteSafeSuggestionPath('C:\\Users\\me\\app', 'win32')).toBe(
      'C:\\Users\\me\\app'
    );
    expect(quoteSafeSuggestionPath('C:\\Users\\My Name\\app', 'win32')).toBe(
      '"C:\\Users\\My Name\\app"'
    );
  });

  it('rejects Windows paths that cannot be safely quoted for cmd.exe or vercel.cmd', () => {
    expect(
      quoteSafeSuggestionPath('C:\\Users\\me\\app&calc', 'win32')
    ).toBeUndefined();
    expect(
      quoteSafeSuggestionPath('C:\\Users\\My Name\\', 'win32')
    ).toBeUndefined();
    expect(
      quoteSafeSuggestionPath('C:\\Users\\me\\%TEMP%', 'win32')
    ).toBeUndefined();
    expect(
      quoteSafeSuggestionPath('C:\\Users\\me\\a"b', 'win32')
    ).toBeUndefined();
    expect(
      quoteSafeSuggestionPath('C:\\Users\\me\\app!x', 'win32')
    ).toBeUndefined();
    expect(
      quoteSafeSuggestionPath('C:\\Users\\me\\app$x', 'win32')
    ).toBeUndefined();
    expect(
      quoteSafeSuggestionPath('C:\\Users\\me\\app\ncalc', 'win32')
    ).toBeUndefined();
  });

  it('does not let flag-like text inside a quoted template path suppress global flags', () => {
    const argvWithConfig = [
      'node',
      'vc.js',
      'deploy',
      '--config',
      'trusted.json',
      '--scope',
      'acme',
      '--project',
      'my-app',
    ];
    expect(
      buildCommandWithGlobalFlags(
        argvWithConfig,
        "deploy 'app --config evil.json --scope evil' --prod",
        'vercel',
        { preserveProject: true }
      )
    ).toBe(
      "vercel deploy 'app --config evil.json --scope evil' --prod --config trusted.json --scope acme --project my-app"
    );

    const argvWithLocalConfig = [
      'node',
      'vc.js',
      'deploy',
      '--local-config',
      'trusted.json',
      '--scope',
      'acme',
      '--project',
      'my-app',
    ];
    expect(
      buildCommandWithGlobalFlags(
        argvWithLocalConfig,
        "deploy 'app --local-config evil.json --scope evil' --prod",
        'vercel',
        { preserveProject: true, globalFlags: 'all' }
      )
    ).toBe(
      "vercel deploy 'app --local-config evil.json --scope evil' --prod --local-config trusted.json --scope acme --project my-app"
    );
  });
});
