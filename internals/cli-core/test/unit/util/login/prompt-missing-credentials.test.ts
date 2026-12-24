import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import login from '../../../../src/commands/login';
import promptMissingCredentials from '../../../../src/util/login/prompt-missing-credentials';

vi.mock('../../../../src/commands/login');
const mockLogin = vi.mocked(login);
// CI runs skip the login flow, so pretend this isn't one.
vi.mock('ci-info', () => ({ default: { isCI: false } }));

describe('promptMissingCredentials', () => {
  beforeEach(() => {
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

  it('still starts login for an agent without --json', async () => {
    client.isAgent = true;
    client.setArgv('env', 'ls');

    expect(await promptMissingCredentials(client)).toEqual(0);

    expect(mockLogin).toHaveBeenCalledTimes(1);
  });

  describe('on a terminal', () => {
    const stdoutIsTTY = process.stdout.isTTY;
    beforeEach(() => {
      process.stdout.isTTY = true;
      client.isAgent = false;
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
      expect(client.stderr.getFullOutput()).toContain(
        'No existing credentials found. Please run'
      );
    });
  });
});
