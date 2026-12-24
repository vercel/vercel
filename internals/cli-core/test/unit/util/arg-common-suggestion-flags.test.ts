import { afterEach, describe, expect, it } from 'vitest';
import {
  getGlobalFlagsFromArgs,
  getProjectOptionFromArgs,
  getSameSubcommandSuggestionFlags,
} from '../../../src/util/arg-common';
import { setCommandFlagsSpecification } from '../../../src/util/get-flags-specification';

afterEach(() => {
  setCommandFlagsSpecification(undefined);
});

// A command whose own parse gives `-p` another meaning, like `--path` in `bisect`.
function runPositionCommand() {
  setCommandFlagsSpecification({ '--position': Number, '-p': '--position' });
}

describe('getSameSubcommandSuggestionFlags', () => {
  it('preserves subcommand value flags and globals for same-command suggestions', () => {
    const afterAdd = ['--slug', 'acme', '--cwd', '/tmp', '--non-interactive'];
    const out = getSameSubcommandSuggestionFlags(afterAdd);
    expect(out).toEqual([
      '--slug',
      'acme',
      '--cwd',
      '/tmp',
      '--non-interactive',
    ]);
  });

  it('does not attach a value to boolean flags', () => {
    const args = ['--yes', '--cwd', '/p'];
    const out = getSameSubcommandSuggestionFlags(args);
    expect(out).toEqual(['--yes', '--cwd', '/p']);
  });

  it('skips bare positionals', () => {
    const args = ['/old', '/new', '--status', '301', '--yes'];
    const out = getSameSubcommandSuggestionFlags(args);
    expect(out).toEqual(['--status', '301', '--yes']);
  });

  it('preserves env suggestion flags but redacts the Environment Variable value', () => {
    const args = [
      '--environment',
      'preview',
      '--git-branch',
      'feature',
      '--deployment',
      'dpl_123',
      '--id',
      'dpl_123',
      '--value',
      'next-value',
    ];
    expect(getSameSubcommandSuggestionFlags(args)).toEqual([
      '--environment',
      'preview',
      '--git-branch',
      'feature',
      '--deployment',
      'dpl_123',
      '--id',
      'dpl_123',
      '--value',
      '"<value>"',
    ]);
    expect(
      getSameSubcommandSuggestionFlags(['--value=next-value', '--yes'])
    ).toEqual(['--value="<value>"', '--yes']);
  });

  it('strips token flags and values', () => {
    const args = [
      '--slug',
      'acme',
      '--token',
      'secret-token',
      '-t=other-secret',
      '--yes',
    ];
    const out = getSameSubcommandSuggestionFlags(args);
    expect(out).toEqual(['--slug', 'acme', '--yes']);
  });

  it('strips bare --token values that start with a dash', () => {
    const args = ['--slug', 'acme', '--token', '-secret-token', '--yes'];
    const out = getSameSubcommandSuggestionFlags(args);
    expect(out).toEqual(['--slug', 'acme', '--yes']);
  });

  it('keeps the value of -p, like --project', () => {
    expect(getSameSubcommandSuggestionFlags(['-p', 'acme', '--yes'])).toEqual([
      '-p',
      'acme',
      '--yes',
    ]);
    expect(getSameSubcommandSuggestionFlags(['-yp', 'acme'])).toEqual([
      '-yp',
      'acme',
    ]);
  });

  it('treats -n like --limit', () => {
    expect(getSameSubcommandSuggestionFlags(['-n', '5', '--yes'])).toEqual(
      getSameSubcommandSuggestionFlags(['--limit', '5', '--yes']).map(arg =>
        arg === '--limit' ? '-n' : arg
      )
    );
  });

  it('leaves -p alone where it means something else', () => {
    runPositionCommand();
    expect(getSameSubcommandSuggestionFlags(['-p', '2', '--yes'])).toEqual([
      '-p',
      '--yes',
    ]);
  });

  it('names the token with VERCEL_TOKEN when it keeps --api', () => {
    // Run: vercel teams switch --non-interactive --api <url> --token <value>
    // Before this change: ['--non-interactive', '--api', 'https://alt.example']
    const out = getSameSubcommandSuggestionFlags([
      '--non-interactive',
      '--api',
      'https://alt.example',
      '--token',
      'secret-token',
    ]);
    expect(out).toEqual([
      '--non-interactive',
      '--api',
      'https://alt.example',
      '--token',
      'VERCEL_TOKEN',
    ]);
  });
});

describe('getProjectOptionFromArgs', () => {
  it('reads spaced and joined project options', () => {
    expect(getProjectOptionFromArgs(['--project', 'payments-api'])).toBe(
      'payments-api'
    );
    expect(getProjectOptionFromArgs(['--project=payments-api'])).toBe(
      'payments-api'
    );
  });

  it('ignores project options passed to a child command', () => {
    expect(
      getProjectOptionFromArgs(['--', '--project', 'child-project'])
    ).toBeUndefined();
  });

  it('reads -p, alone or last in a group, like --project', () => {
    expect(getProjectOptionFromArgs(['-p', 'payments-api'])).toBe(
      'payments-api'
    );
    expect(getProjectOptionFromArgs(['-yp', 'payments-api'])).toBe(
      'payments-api'
    );
    expect(getProjectOptionFromArgs(['--', '-p', 'child'])).toBeUndefined();
  });

  it('ignores -p where the command reads it as another option', () => {
    runPositionCommand();
    expect(getProjectOptionFromArgs(['-p', '2'])).toBeUndefined();
  });
});

describe('getGlobalFlagsFromArgs with project context', () => {
  it('preserves project context while removing unrelated and sensitive flags', () => {
    expect(
      getGlobalFlagsFromArgs(
        [
          '--project',
          'payments-api',
          '--cwd',
          '/tmp/project',
          '--token',
          'secret',
          '--status',
          '301',
        ],
        { preserveProject: true }
      )
    ).toEqual(['--cwd', '/tmp/project', '--project', 'payments-api']);
  });

  it('preserves -p as the same --project context', () => {
    const args = ['--cwd', '/tmp/project', '--status', '301'];
    expect(
      getGlobalFlagsFromArgs(['-p', 'payments-api', ...args], {
        preserveProject: true,
      })
    ).toEqual(
      getGlobalFlagsFromArgs(['--project', 'payments-api', ...args], {
        preserveProject: true,
      })
    );
  });

  it('ignores project flags passed to a child command', () => {
    expect(
      getGlobalFlagsFromArgs(
        [
          '--cwd',
          '/tmp/project',
          '--',
          '--project',
          'child-project',
          '--scope',
          'child-scope',
          '--cwd',
          '/tmp/child',
        ],
        { preserveProject: true }
      )
    ).toEqual(['--cwd', '/tmp/project']);
  });
});

describe('getGlobalFlagsFromArgs', () => {
  it('drops subcommand-specific flags when suggesting a different command', () => {
    const afterAdd = ['--slug', 'acme', '--cwd', '/tmp', '--status', '301'];
    const out = getGlobalFlagsFromArgs(afterAdd);
    expect(out).toContain('--cwd');
    expect(out).toContain('/tmp');
    expect(out).not.toContain('--slug');
    expect(out).not.toContain('acme');
    expect(out).not.toContain('--status');
    expect(out).not.toContain('301');
  });

  it('strips token flags from preserved globals', () => {
    const afterAdd = [
      '--cwd',
      '/tmp',
      '--non-interactive',
      '--token',
      'secret-token',
      '-t=other-secret',
      '--yes',
    ];
    const out = getGlobalFlagsFromArgs(afterAdd);
    expect(out).toEqual(['--cwd', '/tmp', '--non-interactive']);
  });

  it('strips shorthand -t values that start with a dash', () => {
    const afterAdd = ['--cwd', '/tmp', '-t', '-secret-token', '--yes'];
    const out = getGlobalFlagsFromArgs(afterAdd);
    expect(out).toEqual(['--cwd', '/tmp']);
  });

  // A run with `--api <url> --token <value>` gets suggested next commands that
  // repeat `--api <url>` but (as always) not the token value. Without `--token`,
  // the suggested command would authenticate to <url> with VERCEL_TOKEN or the
  // saved login instead: a token nobody chose to send there. So when `--api` is
  // kept, `--token` is kept too, with the placeholder `VERCEL_TOKEN` as its
  // value, where the token was typed. The real value never appears.
  describe('when the run passes --api and a token', () => {
    const API = ['--api', 'https://api.example.test'];

    it.each([
      { form: '--token <value>', tokenArgs: ['--token', 'secret-token'] },
      { form: '--token=<value>', tokenArgs: ['--token=secret-token'] },
      { form: '-t <value>', tokenArgs: ['-t', 'secret-token'] },
      { form: '-t<value>', tokenArgs: ['-tsecret-token'] },
    ])('keeps --api and replaces $form with --token VERCEL_TOKEN', ({
      tokenArgs,
    }) => {
      // Before this change: ['--api', 'https://api.example.test']
      const out = getGlobalFlagsFromArgs([...API, ...tokenArgs]);
      expect(out).toEqual([...API, '--token', 'VERCEL_TOKEN']);
      expect(out.join(' ')).not.toContain('secret-token');
    });

    it('keeps --api=<url> in its original form', () => {
      expect(
        getGlobalFlagsFromArgs([
          '--api=https://api.example.test',
          '-t',
          'secret-token',
        ])
      ).toEqual(['--api=https://api.example.test', '--token', 'VERCEL_TOKEN']);
    });

    it('finds the token in a short-flag cluster (-dt <value>)', () => {
      // `-dt <value>` is `-d -t <value>`: `-d` stays, the token is replaced.
      expect(getGlobalFlagsFromArgs([...API, '-dt', 'secret-token'])).toEqual([
        ...API,
        '-d',
        '--token',
        'VERCEL_TOKEN',
      ]);
    });
  });

  describe('unchanged: no --token placeholder', () => {
    it('when the run passes a token but no --api', () => {
      // The suggestion targets the default API, as the run did.
      expect(getGlobalFlagsFromArgs(['--token', 'secret-token'])).toEqual([]);
    });

    it('when the run passes --api but no token', () => {
      // The run itself used VERCEL_TOKEN or the saved login, as will the
      // suggestion.
      expect(
        getGlobalFlagsFromArgs(['--api', 'https://api.example.test'])
      ).toEqual(['--api', 'https://api.example.test']);
    });

    it('when the only token comes after --', () => {
      // Arguments after `--` belong to another program, not to Vercel CLI.
      expect(
        getGlobalFlagsFromArgs([
          '--api',
          'https://api.example.test',
          '--',
          '--token',
          'child-token',
        ])
      ).toEqual(['--api', 'https://api.example.test']);
    });
  });
});
