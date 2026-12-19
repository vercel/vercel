import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import login from '../../../../src/commands/login';
import promptMissingCredentials from '../../../../src/util/login/prompt-missing-credentials';

vi.mock('../../../../src/commands/login');
const mockLogin = vi.mocked(login);
// CI runs skip the login flow, so pretend this isn't one unless a test opts in.
const ciInfoMock = vi.hoisted(() => ({ isCI: false }));
vi.mock('ci-info', () => ({ default: ciInfoMock }));

describe('promptMissingCredentials', () => {
  beforeEach(() => {
    ciInfoMock.isCI = false;
    mockLogin.mockReset();
    mockLogin.mockResolvedValue(0);
  });

  it('writes login_required to stderr with --json instead of starting login', async () => {
    client.isAgent = true;
    client.setArgv('env', 'ls', '--json');

    expect(await promptMissingCredentials(client)).toEqual(1);

    expect(mockLogin).not.toHaveBeenCalled();
    expect(client.stdout.getFullOutput()).toEqual('');
    const lines = client.stderr.getFullOutput().trim().split('\n');
    expect(lines).toHaveLength(1);
    const error = JSON.parse(lines[0]);
    expect(error).toMatchObject({
      status: 'error',
      reason: 'login_required',
      message: "You're not logged in.",
      hint: 'Run `vercel login`. It prints a URL and a code. A person opens the URL to approve the login. Or set VERCEL_TOKEN or pass --token, then retry. Create a token at https://vercel.com/account/tokens.',
      userActionRequired: true,
      next: [
        {
          command: 'vercel login',
          when: 'To sign in; a person approves it in a browser',
        },
      ],
    });
    expect(error.hint).not.toContain('interactive terminal');
    expect(error).not.toHaveProperty('feedback');
  });

  it('still starts login for an agent with an interactive TTY without --json', async () => {
    client.isAgent = true;
    client.stdin.isTTY = true;
    client.nonInteractive = false;
    client.setArgv('env', 'ls');

    expect(await promptMissingCredentials(client)).toEqual(0);

    expect(mockLogin).toHaveBeenCalledTimes(1);
  });

  it('fails fast for an agent with non-TTY stdin (e.g. < /dev/null)', async () => {
    client.isAgent = true;
    client.stdin.isTTY = false;
    client.nonInteractive = true;
    client.setArgv(
      'env',
      'pull',
      '.env.test',
      '--environment=production',
      '--yes'
    );

    expect(await promptMissingCredentials(client)).toEqual(1);

    expect(mockLogin).not.toHaveBeenCalled();
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('No existing credentials found. Please run');
    expect(stderr).toContain('--token');
    expect(stderr).toContain('VERCEL_TOKEN');
  });

  it('fails fast for an agent with non-TTY stdin even when client.nonInteractive is false', async () => {
    client.isAgent = true;
    client.stdin.isTTY = false;
    client.nonInteractive = false;
    client.setArgv('env', 'ls');

    expect(await promptMissingCredentials(client)).toEqual(1);

    expect(mockLogin).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain('VERCEL_TOKEN');
  });

  describe('on a terminal', () => {
    const stdoutIsTTY = process.stdout.isTTY;
    beforeEach(() => {
      process.stdout.isTTY = true;
      client.isAgent = false;
      client.nonInteractive = false;
      client.stdin.isTTY = true;
      client.setArgv('env', 'add', 'KEY', 'production');
    });
    afterEach(() => {
      process.stdout.isTTY = stdoutIsTTY;
    });

    it('starts login when stdin is interactive', async () => {
      client.stdin.isTTY = true;

      expect(await promptMissingCredentials(client)).toEqual(0);

      expect(mockLogin).toHaveBeenCalledTimes(1);
    });

    it('does not start login when stdin is piped', async () => {
      client.stdin.isTTY = false;

      expect(await promptMissingCredentials(client)).toEqual(1);

      expect(mockLogin).not.toHaveBeenCalled();
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('No existing credentials found. Please run');
      expect(stderr).toContain('VERCEL_TOKEN');
    });

    it.each([
      ['client.nonInteractive', () => (client.nonInteractive = true)],
      [
        '--non-interactive flag',
        () => client.setArgv('env', 'pull', '--non-interactive'),
      ],
      ['--yes flag', () => client.setArgv('env', 'pull', '--yes')],
      ['-y flag', () => client.setArgv('env', 'pull', '-y')],
      ['CI environment', () => (ciInfoMock.isCI = true)],
    ])('does not start login on a TTY with %s', async (_label, setup) => {
      setup();

      expect(await promptMissingCredentials(client)).toEqual(1);

      expect(mockLogin).not.toHaveBeenCalled();
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('No existing credentials found. Please run');
      expect(stderr).toContain('--token');
      expect(stderr).toContain('VERCEL_TOKEN');
    });

    it('ignores --yes and --non-interactive after --', async () => {
      client.setArgv('env', 'pull', '--', '--yes', '--non-interactive');

      expect(await promptMissingCredentials(client)).toEqual(0);

      expect(mockLogin).toHaveBeenCalledTimes(1);
    });
  });
});
