import stripAnsi from 'strip-ansi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readGlobalConfigFile,
  writeGlobalConfigFile,
} from '@vercel/cli-config';
import {
  MFA_REMINDER_INTERVAL_MS,
  MFA_SETUP_URL,
  prepareMfaReminder,
  showMfaReminder,
} from '../../../../src/util/mfa/reminder';
import { getConfigFilePath } from '../../../../src/util/config/files';
import { client } from '../../../mocks/client';

const ciInfo = vi.hoisted(() => ({ isCI: false }));
vi.mock('ci-info', () => ({ default: ciInfo }));

const HEADLINE =
  'Help protect your Vercel account from unauthorized access with two-factor authentication (2FA).';
const AGENT_LINE =
  'The account owner must enable 2FA in a browser. Give this link to the user.';

function stderr() {
  return stripAnsi(client.stderr.getFullOutput());
}

function savedCheckedAt() {
  return readGlobalConfigFile(getConfigFilePath()).mfaReminderCheckedAt;
}

/** Counts `/v2/user` requests. */
function useUserWithMfa(mfa?: { enabled: boolean; hasTotp: boolean }) {
  let requests = 0;
  const user = {
    id: 'user_123',
    email: 'user@example.com',
    username: 'user',
    ...(mfa ? { mfa } : {}),
  };
  client.scenario.get('/v2/user', (_req, res) => {
    requests++;
    res.json({ user });
  });
  return { requests: () => requests };
}

async function run(command: string, exitCode = 0) {
  const state = await prepareMfaReminder(client, command);
  await showMfaReminder(client, state, exitCode);
  return state;
}

describe('MFA reminder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
    ciInfo.isCI = false;
    client.stdin.isTTY = true;
    client.config = {};
    writeGlobalConfigFile(getConfigFilePath(), {});
    delete process.env.VERCEL_GUIDANCE_DISABLED;
  });

  afterEach(() => {
    vi.useRealTimers();
    delete process.env.VERCEL_GUIDANCE_DISABLED;
  });

  it('shows the reminder after deploy when the user has no 2FA', async () => {
    useUserWithMfa();
    await run('deploy');

    const out = stderr();
    expect(out).toContain(`! ${HEADLINE}`);
    expect(out).toContain(`! ${HEADLINE}\n  ${MFA_SETUP_URL}\n`);
    expect(out).not.toContain('Enable 2FA');
    expect(out).not.toContain(AGENT_LINE);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(typeof savedCheckedAt()).toBe('number');
  });

  it.each([
    ['an authenticator app', { enabled: true, hasTotp: true }],
    ['passkeys only', { enabled: true, hasTotp: false }],
  ])('stays silent for a user with %s', async (_label, mfa) => {
    useUserWithMfa(mfa);
    await run('deploy');

    expect(stderr()).not.toContain(HEADLINE);
    expect(typeof savedCheckedAt()).toBe('number');
  });

  it('checks at most once in 7 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = new Date('2026-11-01T00:00:00Z').getTime();
    vi.setSystemTime(start);
    const lookups = useUserWithMfa();

    await run('deploy');
    expect(lookups.requests()).toBe(1);

    client.user = undefined;
    vi.setSystemTime(start + MFA_REMINDER_INTERVAL_MS - 1);
    expect(await run('deploy')).toBeUndefined();
    expect(lookups.requests()).toBe(1);

    vi.setSystemTime(start + MFA_REMINDER_INTERVAL_MS);
    expect(await run('deploy')).toBeDefined();
    expect(lookups.requests()).toBe(2);
  });

  it('keeps the 7-day interval across CLI runs through config.json', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = new Date('2026-11-01T00:00:00Z').getTime();
    vi.setSystemTime(start);
    let lookups = useUserWithMfa();

    await run('deploy');
    expect(stderr()).toContain(HEADLINE);
    expect(savedCheckedAt()).toBe(start);

    // A new process: fresh client state, with the config loaded from disk.
    const newRun = () => {
      client.reset();
      client.stdin.isTTY = true;
      client.config = readGlobalConfigFile(getConfigFilePath());
      lookups = useUserWithMfa();
    };

    newRun();
    vi.setSystemTime(start + 6 * 24 * 60 * 60 * 1000);
    await run('deploy');
    expect(stderr()).not.toContain(HEADLINE);
    expect(lookups.requests()).toBe(0);
    expect(savedCheckedAt()).toBe(start);

    newRun();
    const weekLater = start + MFA_REMINDER_INTERVAL_MS;
    vi.setSystemTime(weekLater);
    await run('deploy');
    expect(stderr()).toContain(HEADLINE);
    expect(lookups.requests()).toBe(1);
    expect(savedCheckedAt()).toBe(weekLater);
  });

  it('saves only the check time to config.json', async () => {
    useUserWithMfa();
    writeGlobalConfigFile(getConfigFilePath(), { currentTeam: 'team_saved' });
    // A per-run override, for example from --scope, must not be saved.
    client.config = { currentTeam: 'team_from_scope' };
    await run('deploy');

    const saved = readGlobalConfigFile(getConfigFilePath());
    expect(saved.currentTeam).toBe('team_saved');
    expect(typeof saved.mfaReminderCheckedAt).toBe('number');
  });

  it('is due when the saved check time is in the future', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = new Date('2026-11-01T00:00:00Z').getTime();
    vi.setSystemTime(now);
    const lookups = useUserWithMfa();
    client.config = { mfaReminderCheckedAt: now + 30 * 24 * 60 * 60 * 1000 };

    await run('deploy');
    expect(lookups.requests()).toBe(1);
    expect(stderr()).toContain(HEADLINE);
    expect(savedCheckedAt()).toBe(now);
  });

  it('shows the reminder after login with the new credentials', async () => {
    useUserWithMfa();
    client.authConfig = { skipWrite: true };
    const state = await prepareMfaReminder(client, 'login');
    client.authConfig = { token: 'new_token', skipWrite: true };
    await showMfaReminder(client, state, 0);

    expect(stderr()).toContain(HEADLINE);
  });

  it('looks up the user before logout deletes the credentials', async () => {
    const lookups = useUserWithMfa();
    const state = await prepareMfaReminder(client, 'logout');
    expect(lookups.requests()).toBe(1);

    client.authConfig = { skipWrite: true };
    await showMfaReminder(client, state, 0);

    expect(stderr()).toContain(HEADLINE);
    expect(lookups.requests()).toBe(1);
  });

  it('skips logout when the user is not logged in', async () => {
    const lookups = useUserWithMfa();
    client.authConfig = { skipWrite: true };
    expect(await run('logout')).toBeUndefined();
    expect(lookups.requests()).toBe(0);
  });

  it('skips commands that are not on the list', async () => {
    const lookups = useUserWithMfa();
    expect(await run('whoami')).toBeUndefined();
    expect(lookups.requests()).toBe(0);
  });

  it('shows the reminder on any command during the first run', async () => {
    useUserWithMfa();
    client.config = { usedBefore: false };
    await run('whoami');

    expect(stderr()).toContain(HEADLINE);
  });

  it('shows the reminder with agent guidance to a detected agent', async () => {
    useUserWithMfa();
    client.isAgent = true;
    client.nonInteractive = true;
    client.stdin.isTTY = false;
    client.stderr.isTTY = false;
    await run('deploy');

    const out = stderr();
    expect(out).toContain(HEADLINE);
    expect(out).toContain(
      `! ${HEADLINE}\n  ${MFA_SETUP_URL}\n  ${AGENT_LINE}\n`
    );
  });

  it.each([
    ['--json', () => client.setArgv('deploy', '--json')],
    [
      'an agent with --json',
      () => {
        client.isAgent = true;
        client.setArgv('deploy', '--json');
      },
    ],
    ['CI', () => (ciInfo.isCI = true)],
    [
      'a script without a TTY',
      () => {
        client.stdin.isTTY = false;
        client.stderr.isTTY = false;
      },
    ],
    [
      'VERCEL_GUIDANCE_DISABLED',
      () => (process.env.VERCEL_GUIDANCE_DISABLED = '1'),
    ],
    ['--help', () => client.setArgv('deploy', '--help')],
  ])('skips %s without using the interval', async (_label, setup) => {
    const lookups = useUserWithMfa();
    setup();
    expect(await run('deploy')).toBeUndefined();

    expect(stderr()).not.toContain(HEADLINE);
    expect(lookups.requests()).toBe(0);
    expect(savedCheckedAt()).toBeUndefined();
  });

  it('skips a failed command without using the interval', async () => {
    const lookups = useUserWithMfa();
    await run('deploy', 1);

    expect(stderr()).not.toContain(HEADLINE);
    expect(lookups.requests()).toBe(0);
    expect(savedCheckedAt()).toBeUndefined();
  });

  it('records the check when the user lookup fails', async () => {
    client.scenario.get('/v2/user', (_req, res) => {
      res.status(500).json({ error: { code: 'internal', message: 'down' } });
    });
    await run('deploy');

    expect(stderr()).not.toContain(HEADLINE);
    expect(typeof savedCheckedAt()).toBe('number');
  });
});
