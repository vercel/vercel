import { afterEach, describe, expect, it } from 'vitest';
import {
  protectArgValues,
  quoteEnvPlaceholder,
  resetProtectedArgValues,
  stripSensitiveAuthArgs,
} from '../../../src/util/redact-args';
import { findEnvPlaceholder } from '../../../src/util/deploy/create-if-missing-command';
import { buildCommandWithYes } from '../../../src/util/agent-output';
import { getNextPageCommand } from '../../../src/util/pagination';
import getCommandFlags from '../../../src/util/get-command-flags';

describe('stripSensitiveAuthArgs', () => {
  it('removes tokens and their values', () => {
    expect(
      stripSensitiveAuthArgs(['deploy', '--token', 'secret', '-t', 'secret'])
    ).toEqual(['deploy']);
    expect(stripSensitiveAuthArgs(['deploy', '--token=secret'])).toEqual([
      'deploy',
    ]);
  });

  it('replaces Environment Variable values with a placeholder', () => {
    expect(
      stripSensitiveAuthArgs([
        'deploy',
        '-e',
        'API_KEY=secret',
        '--env=DB_URL=postgres://secret',
        '-b',
        'NPM_TOKEN=secret',
        '--build-env=SENTRY_TOKEN=secret',
      ])
    ).toEqual([
      'deploy',
      '-e',
      'API_KEY=<VALUE>',
      '--env=DB_URL=<VALUE>',
      '-b',
      'NPM_TOKEN=<VALUE>',
      '--build-env=SENTRY_TOKEN=<VALUE>',
    ]);
  });

  it('uses the placeholder deploy rejects, quoted for a shell', () => {
    const [, , pair] = stripSensitiveAuthArgs([
      'deploy',
      '--env',
      'KEY=s3cret',
    ]);
    expect(findEnvPlaceholder({ '--env': [pair] })).toEqual({
      flag: '--env',
      key: 'KEY',
    });
    expect(quoteEnvPlaceholder(pair)).toBe("'KEY=<VALUE>'");
    expect(quoteEnvPlaceholder('--prod')).toBe('--prod');
  });

  it('keeps keys without values, empty values, and environment names', () => {
    expect(
      stripSensitiveAuthArgs(['deploy', '-e', 'FROM_SHELL', '-e', 'EMPTY='])
    ).toEqual(['deploy', '-e', 'FROM_SHELL', '-e', 'EMPTY=']);
    expect(stripSensitiveAuthArgs(['flags', 'ls', '-e', 'production'])).toEqual(
      ['flags', 'ls', '-e', 'production']
    );
  });

  it('removes a token that follows an Environment Variable flag', () => {
    expect(
      stripSensitiveAuthArgs(['deploy', '-e', '--token', 'secret'])
    ).toEqual(['deploy', '-e']);
  });

  it('removes tokens and Environment Variable values in combined short flags', () => {
    expect(
      stripSensitiveAuthArgs([
        'deploy',
        '-dt',
        'secret',
        '-ye',
        'KEY=secret',
        '--prod',
      ])
    ).toEqual(['deploy', '-d', '-ye', 'KEY=<VALUE>', '--prod']);
    expect(stripSensitiveAuthArgs(['deploy', '-yd', 'x.html'])).toEqual([
      'deploy',
      '-yd',
      'x.html',
    ]);
  });

  it('removes a token attached to -t without splitting it into flags', () => {
    expect(
      stripSensitiveAuthArgs([
        'deploy',
        '-tAbCdEfGhIjKlMnOpQrStUvWx',
        '-tvca_secret',
        '-dtAbCdEf',
        'x.html',
      ])
    ).toEqual(['deploy', '-d', 'x.html']);
  });

  it('removes only tokens after --', () => {
    expect(
      stripSensitiveAuthArgs([
        'dev',
        '--',
        '-ab',
        '-e',
        'KEY=value',
        '--token',
        'secret',
      ])
    ).toEqual(['dev', '--', '-ab', '-e', 'KEY=value']);
  });

  it('keeps numbers and single short flags as they are', () => {
    expect(
      stripSensitiveAuthArgs(['ls', '--limit', '-10', '-y', '--prod'])
    ).toEqual(['ls', '--limit', '-10', '-y', '--prod']);
  });

  it('drops SDK keys and values attached to --sdk-key', () => {
    expect(
      stripSensitiveAuthArgs([
        'flags',
        'datafile',
        '--sdk-key=vf_server_secret1',
        '--sdk-key',
        'vf_client_secret2',
        '--json',
      ])
    ).toEqual(['flags', 'datafile', '--sdk-key', '--json']);
  });

  it('replaces Blob credential values with their variable names', () => {
    expect(
      stripSensitiveAuthArgs([
        'blob',
        'set-ttl',
        'file.txt',
        '--rw-token',
        'vercel_blob_rw_secret',
        '--oidc-token=eyJhbGciOi',
        '--store',
        'store_123',
        '--ttl-days',
        '7',
      ])
    ).toEqual([
      'blob',
      'set-ttl',
      'file.txt',
      '--rw-token',
      'BLOB_READ_WRITE_TOKEN',
      '--oidc-token=VERCEL_OIDC_TOKEN',
      '--store',
      'store_123',
      '--ttl-days',
      '7',
    ]);
  });

  it('drops --token and -t with their values in every spelling', () => {
    expect(
      stripSensitiveAuthArgs([
        'ls',
        '--token',
        'secret1',
        '--token=secret2',
        '-t',
        'secret3',
        '-t=secret4',
      ])
    ).toEqual(['ls']);
  });

  it('replaces --value contents in both forms and keeps the flag', () => {
    expect(
      stripSensitiveAuthArgs([
        'env',
        'add',
        'API_KEY',
        '--value',
        'secret',
        '--yes',
      ])
    ).toEqual(['env', 'add', 'API_KEY', '--value', '"<value>"', '--yes']);
    expect(
      stripSensitiveAuthArgs(['env', 'add', 'API_KEY', '--value=secret'])
    ).toEqual(['env', 'add', 'API_KEY', '--value="<value>"']);
  });

  it('redacts a value and drops a token in the same command', () => {
    expect(
      stripSensitiveAuthArgs([
        'env',
        'add',
        'API_KEY',
        '--token',
        'secret-token',
        '--value',
        'secret-value',
      ])
    ).toEqual(['env', 'add', 'API_KEY', '--value', '"<value>"']);
  });

  it.each([
    [['--token', 'secret-token']],
    [['--token=secret-token']],
    [['-t', 'secret-token']],
    [['-tsecret-token']],
    [['-yt', 'secret-token']],
  ])('redacts a value whose token flag sits between --value and the value (%j)', token => {
    expect(
      stripSensitiveAuthArgs([
        'env',
        'add',
        'API_KEY',
        '--value',
        ...token,
        'secret-value',
        '--yes',
      ])
    ).toEqual([
      'env',
      'add',
      'API_KEY',
      '--value',
      ...(token[0] === '-yt' ? ['-y'] : []),
      '"<value>"',
      '--yes',
    ]);
  });

  it('keeps a global option and its value between --value and the value', () => {
    expect(
      stripSensitiveAuthArgs([
        'env',
        'add',
        'API_KEY',
        '--value',
        '--scope',
        'team-slug',
        'secret-value',
        '--yes',
      ])
    ).toEqual([
      'env',
      'add',
      'API_KEY',
      '--value',
      '--scope',
      'team-slug',
      '"<value>"',
      '--yes',
    ]);
  });

  it('keeps a global option with an attached value between --value and the value', () => {
    expect(
      stripSensitiveAuthArgs([
        'env',
        'add',
        'API_KEY',
        '--value',
        '--scope=team-slug',
        'secret-value',
      ])
    ).toEqual([
      'env',
      'add',
      'API_KEY',
      '--value',
      '--scope=team-slug',
      '"<value>"',
    ]);
  });

  it('keeps --value after -- as it is, since it belongs to the child command', () => {
    expect(
      stripSensitiveAuthArgs(['run', 'script', '--', '--value', 'secret'])
    ).toEqual(['run', 'script', '--', '--value', 'secret']);
  });

  it('names the variable in place of a Blob credential, and keeps the option', () => {
    // Without the option the command would use the credentials in the
    // environment, which can belong to another store.
    expect(
      stripSensitiveAuthArgs([
        'blob',
        'delete',
        'photo.png',
        '--rw-token',
        'vercel_blob_rw_secret1',
      ])
    ).toEqual([
      'blob',
      'delete',
      'photo.png',
      '--rw-token',
      'BLOB_READ_WRITE_TOKEN',
    ]);
    expect(
      stripSensitiveAuthArgs([
        'blob',
        'list',
        '--rw-token=vercel_blob_rw_secret2',
        '--oidc-token',
        'secret3',
        '--oidc-token=secret4',
        '--store',
        'store_abc',
      ])
    ).toEqual([
      'blob',
      'list',
      '--rw-token=BLOB_READ_WRITE_TOKEN',
      '--oidc-token',
      'VERCEL_OIDC_TOKEN',
      '--oidc-token=VERCEL_OIDC_TOKEN',
      '--store',
      'store_abc',
    ]);
    // A different option that only shares the ending stays.
    expect(
      stripSensitiveAuthArgs(['storage', 'connect', 'store', '--add-rw-token'])
    ).toEqual(['storage', 'connect', 'store', '--add-rw-token']);
  });

  it('drops a token passed inside a group of short flags and keeps the rest', () => {
    expect(stripSensitiveAuthArgs(['vcr', 'ls', '-dt', 'secret'])).toEqual([
      'vcr',
      'ls',
      '-d',
    ]);
    expect(stripSensitiveAuthArgs(['ls', '-dyt', 'secret', '--json'])).toEqual([
      'ls',
      '-dy',
      '--json',
    ]);
  });

  it('drops the token after a group the parser would reject', () => {
    expect(stripSensitiveAuthArgs(['ls', '-td', 'secret'])).toEqual(['ls']);
  });

  it('keeps a group after -- as it is, since it belongs to the child command', () => {
    expect(
      stripSensitiveAuthArgs(['curl', '/api', '--', '-st', 'http://x'])
    ).toEqual(['curl', '/api', '--', '-st', 'http://x']);
  });

  it('leaves groups without t alone', () => {
    expect(stripSensitiveAuthArgs(['ls', '-dy', 'value'])).toEqual([
      'ls',
      '-dy',
      'value',
    ]);
  });
});

// With `--api`, a suggested command that drops the token would authenticate to
// that API with VERCEL_TOKEN from the environment or the saved login instead,
// a credential nobody chose to send there. So the token becomes the
// placeholder `VERCEL_TOKEN`, where it was typed. Without `--api` it is still
// removed.
describe('stripSensitiveAuthArgs with --api', () => {
  const API = ['--api', 'https://alt.example'];

  it.each([
    { form: '--token <value>', tokenArgs: ['--token', 'secret'] },
    { form: '--token=<value>', tokenArgs: ['--token=secret'] },
    { form: '-t <value>', tokenArgs: ['-t', 'secret'] },
    { form: '-t=<value>', tokenArgs: ['-t=secret'] },
    { form: '-t<value>', tokenArgs: ['-tvca_secret'] },
  ])('replaces $form with --token VERCEL_TOKEN where it was', ({
    tokenArgs,
  }) => {
    const out = stripSensitiveAuthArgs([
      'teams',
      'ls',
      ...API,
      ...tokenArgs,
      '--yes',
    ]);
    // Without `--api`: ['teams', 'ls', '--yes']
    expect(out).toEqual([
      'teams',
      'ls',
      ...API,
      '--token',
      'VERCEL_TOKEN',
      '--yes',
    ]);
    expect(out.join(' ')).not.toContain('secret');
  });

  it('replaces a token in a group of short flags and keeps the rest', () => {
    expect(stripSensitiveAuthArgs(['ls', '-dt', 'secret', ...API])).toEqual([
      'ls',
      '-d',
      '--token',
      'VERCEL_TOKEN',
      ...API,
    ]);
  });

  it('names the token once when it was passed twice', () => {
    expect(
      stripSensitiveAuthArgs(['ls', '-t', 'a', '--token', 'b', ...API])
    ).toEqual(['ls', '--token', 'VERCEL_TOKEN', ...API]);
  });

  it('still removes a token after --, which belongs to the child command', () => {
    expect(
      stripSensitiveAuthArgs(['env', 'run', ...API, '--', '--token', 'child'])
    ).toEqual(['env', 'run', ...API, '--']);
  });

  it('ignores an --api after --', () => {
    expect(
      stripSensitiveAuthArgs(['env', 'run', '-t', 'secret', '--', ...API])
    ).toEqual(['env', 'run', '--', ...API]);
  });
});

describe('commands built from argv', () => {
  it('never print a grouped -t token in the next-page command', () => {
    const command = getNextPageCommand(
      ['node', 'vercel', 'vcr', 'ls', '-dt', 'secret'],
      'c2'
    );
    expect(command).toBe('vercel vcr ls -d --next=c2');
    expect(command).not.toContain('secret');
  });

  it('never print a grouped -t token in the --yes command', () => {
    const command = buildCommandWithYes([
      'node',
      'vercel',
      'project',
      'rm',
      'acme-web',
      '-dt',
      'secret',
    ]);
    expect(command).toBe('vercel project rm acme-web -d --yes');
  });

  it('name the token in the next-page command when it keeps --api', () => {
    const command = getNextPageCommand(
      [
        'node',
        'vercel',
        'dns',
        'ls',
        '--api',
        'https://alt.example',
        '--token',
        'secret',
      ],
      'c2'
    );
    expect(command).toBe(
      'vercel dns ls --api https://alt.example --token VERCEL_TOKEN --next=c2'
    );
  });

  it('never print a Blob read-write token in the --yes command', () => {
    const command = buildCommandWithYes([
      'node',
      'vercel',
      'blob',
      'empty-store',
      '--rw-token',
      'vercel_blob_rw_secret',
    ]);
    // The option stays, so the command still acts on the store it named.
    expect(command).toBe(
      'vercel blob empty-store --rw-token BLOB_READ_WRITE_TOKEN --yes'
    );
  });
});

describe('protectArgValues', () => {
  afterEach(resetProtectedArgValues);

  it('replaces a registered token with NAME=<VALUE>, also after "--"', () => {
    const token = 'API_KEY=secret=x y';
    protectArgValues([token]);
    expect(
      stripSensitiveAuthArgs([
        'env',
        'set',
        token,
        '-e',
        'preview',
        '--',
        token,
      ])
    ).toEqual([
      'env',
      'set',
      'API_KEY=<VALUE>',
      '-e',
      'preview',
      '--',
      'API_KEY=<VALUE>',
    ]);
    expect(buildCommandWithYes(['node', 'vercel', 'env', 'set', token])).toBe(
      "vercel env set 'API_KEY=<VALUE>' --yes"
    );
  });

  it('leaves a token that is not registered untouched', () => {
    protectArgValues(['API_KEY=secret']);
    const args = ['build', 'OTHER=value', '--cwd=a=b', 'API_KEY'];
    expect(stripSensitiveAuthArgs(args)).toEqual(args);
  });

  it('forgets the tokens after a reset', () => {
    protectArgValues(['API_KEY=secret']);
    resetProtectedArgValues();
    const args = ['env', 'set', 'API_KEY=secret'];
    expect(stripSensitiveAuthArgs(args)).toEqual(args);
  });
});

describe('getCommandFlags', () => {
  it('never includes --token in a suggested command', () => {
    expect(
      getCommandFlags({ '--limit': 1, '--token': 'secret', '--debug': true })
    ).toBe(' --limit 1 --debug');
  });

  it('names the token with VERCEL_TOKEN when it keeps --api', () => {
    expect(
      getCommandFlags({
        '--api': 'https://alt.example',
        '--token': 'secret',
        '--limit': 1,
      })
    ).toBe(' --api https://alt.example --token VERCEL_TOKEN --limit 1');
    expect(
      getCommandFlags({ '--api': 'https://alt.example', '--token': 'secret' }, [
        '--api',
      ])
    ).toBe('');
  });
});
