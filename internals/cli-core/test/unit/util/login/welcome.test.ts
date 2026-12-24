import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Writable } from 'node:stream';
import { mkdirSync, rmSync } from 'node:fs';
import ciInfo from 'ci-info';
import {
  readGlobalConfigFile,
  writeGlobalConfigFile,
} from '@vercel/cli-config';
import type Client from '../../../../src/util/client';
import output from '../../../../src/output-manager';
import { getConfigFilePath } from '../../../../src/util/config/files';
import {
  canShowSignInWelcome,
  canShowSignInIntroduction,
  markSignInIntroductionSeen,
  markSignInWelcomeSeen,
  reserveSignInWelcome,
  startSignInWelcome,
} from '../../../../src/util/login/welcome';
const oldCI = ciInfo.isCI;
let client: Client;
beforeEach(() => {
  vi.stubEnv('NO_COLOR', '');
  vi.stubEnv('FORCE_COLOR', '1');
  vi.stubEnv('NO_MOTION', '');
  vi.stubEnv('REDUCE_MOTION', '');
  vi.stubEnv('VERCEL_ACCESSIBLE', '');
  vi.stubEnv('TERM', 'xterm-256color');
  Object.assign(ciInfo, { isCI: false });
  const stream = Object.assign(
    new Writable({
      write(_chunk, _enc, cb) {
        cb();
      },
    }),
    { isTTY: true, columns: 80, rows: 24 }
  );
  client = {
    config: { usedBefore: false },
    isAgent: false,
    nonInteractive: false,
    stdin: { isTTY: true },
    stderr: stream,
    argv: ['node', 'vc', 'login'],
  } as unknown as Client;
  output.initialize({
    stream: client.stderr,
    noColor: false,
    debug: false,
    hideSpinners: false,
  });
});
afterEach(() => {
  Object.assign(ciInfo, { isCI: oldCI });
  vi.unstubAllEnvs();
  output.stopSpinner();
});
describe('sign-in welcome eligibility and persistence', () => {
  it.each([
    undefined,
    true,
  ])('treats missing history as seen for an existing profile (usedBefore: %s)', usedBefore => {
    client.config = { usedBefore };
    expect(canShowSignInWelcome(client)).toBe(false);
    expect(canShowSignInIntroduction(client)).toBe(false);
  });
  it('honors explicit unseen markers independently of legacy history', () => {
    client.config = {
      usedBefore: true,
      loginWelcomeSeen: false,
      loginIntroductionSeen: false,
    };
    expect(canShowSignInWelcome(client)).toBe(true);
    expect(canShowSignInIntroduction(client)).toBe(true);
  });
  it('reserves the banner before instructions, measuring wrapped URL rows', () => {
    Object.assign(client.stderr, { columns: 31, rows: 24 });
    const write = vi.spyOn(output, 'print');
    const layout = reserveSignInWelcome(client, 'Visit ' + 'x'.repeat(65));
    expect(layout).toMatchObject({ columns: 31, rows: 24, footerRows: 5 });
    expect(layout?.instructions).toBe('\n  Visit ' + 'x'.repeat(65) + '\n\n');
    expect(write).not.toHaveBeenCalled();
    Object.assign(client.stderr, { columns: 50 });
    expect(
      startSignInWelcome(client, undefined, undefined, undefined, layout)
    ).toBeNull();
    write.mockRestore();
  });
  it('keeps the normal flow when instructions cannot safely fit above the spinner', () => {
    Object.assign(client.stderr, { columns: 31, rows: 16 });
    expect(
      reserveSignInWelcome(client, 'Visit ' + 'x'.repeat(400))
    ).toBeUndefined();
    expect(reserveSignInWelcome(client, 'Visit 你好')).toBeUndefined();
  });
  it('keeps the useful introduction independent of motion and prior banner history', () => {
    client.config.loginWelcomeSeen = true;
    vi.stubEnv('NO_MOTION', '1');
    expect(canShowSignInWelcome(client)).toBe(false);
    expect(canShowSignInIntroduction(client)).toBe(true);
    client.config.guidance = { enabled: false };
    expect(canShowSignInIntroduction(client)).toBe(false);
    client.config.guidance = { enabled: true };
    vi.stubEnv('VERCEL_GUIDANCE_DISABLED', '1');
    expect(canShowSignInIntroduction(client)).toBe(false);
  });
  it('persists introduction history separately without changing saved scope', () => {
    const path = getConfigFilePath();
    writeGlobalConfigFile(path, {
      currentTeam: 'saved-team',
      loginWelcomeSeen: true,
    });
    markSignInIntroductionSeen(client);
    expect(readGlobalConfigFile(path)).toMatchObject({
      currentTeam: 'saved-team',
      loginWelcomeSeen: true,
      loginIntroductionSeen: true,
    });
    expect(canShowSignInIntroduction(client)).toBe(false);
  });
  it('allows an unseen interactive human profile', () =>
    expect(canShowSignInWelcome(client)).toBe(true));
  it.each(['isAgent', 'nonInteractive'] as const)('excludes %s', key => {
    client[key] = true;
    expect(canShowSignInWelcome(client)).toBe(false);
  });
  it.each([
    ['--non-interactive=false'],
    ['--no-non-interactive'],
    ['--non-interactive', 'false'],
  ])('allows explicit human interaction in an agent-detected TTY: %j', (...args) => {
    client.isAgent = true;
    client.argv.push(...args);
    output.initialize({ hideSpinners: true });
    expect(canShowSignInWelcome(client)).toBe(true);
    expect(canShowSignInIntroduction(client)).toBe(false);
    expect(output.spinnersHidden).toBe(true);
    client.nonInteractive = true;
    expect(canShowSignInWelcome(client)).toBe(false);
  });
  it('keeps safety gates when an agent explicitly requests interaction', () => {
    client.isAgent = true;
    client.argv.push('--non-interactive=false');
    output.initialize({ hideSpinners: true });
    expect(canShowSignInWelcome(client)).toBe(true);
    client.config.loginWelcomeSeen = true;
    expect(canShowSignInWelcome(client)).toBe(false);
    delete client.config.loginWelcomeSeen;
    Object.assign(ciInfo, { isCI: true });
    expect(canShowSignInWelcome(client)).toBe(false);
    Object.assign(ciInfo, { isCI: false });
    client.argv.push('--json');
    expect(canShowSignInWelcome(client)).toBe(false);
    client.argv.pop();
    client.stdin.isTTY = false;
    expect(canShowSignInWelcome(client)).toBe(false);
    client.stdin.isTTY = true;
    client.stderr.isTTY = false;
    expect(canShowSignInWelcome(client)).toBe(false);
    client.stderr.isTTY = true;
    vi.stubEnv('NO_MOTION', '1');
    expect(canShowSignInWelcome(client)).toBe(false);
  });
  it('does not override hidden progress for a human without agent detection', () => {
    client.argv.push('--non-interactive=false');
    output.initialize({ hideSpinners: true });
    expect(canShowSignInWelcome(client)).toBe(false);
  });
  it.each([
    'NO_COLOR',
    'NO_MOTION',
    'REDUCE_MOTION',
    'VERCEL_ACCESSIBLE',
  ])('respects %s', key => {
    vi.stubEnv(key, '1');
    expect(canShowSignInWelcome(client)).toBe(false);
  });
  it('excludes seen profiles, CI, JSON, pipes and small terminals', () => {
    client.config.loginWelcomeSeen = true;
    expect(canShowSignInWelcome(client)).toBe(false);
    delete client.config.loginWelcomeSeen;
    Object.assign(ciInfo, { isCI: true });
    expect(canShowSignInWelcome(client)).toBe(false);
    Object.assign(ciInfo, { isCI: false });
    client.argv.push('--json');
    expect(canShowSignInWelcome(client)).toBe(false);
    client.argv.pop();
    client.stderr.isTTY = false;
    expect(canShowSignInWelcome(client)).toBe(false);
    client.stderr.isTTY = true;
    client.stderr.rows = 10;
    expect(canShowSignInWelcome(client)).toBe(false);
  });
  it('merges only the marker, preserving saved team and existing first-use state', () => {
    const path = getConfigFilePath();
    writeGlobalConfigFile(path, {
      currentTeam: 'saved-team',
      usedBefore: false,
    });
    client.config.currentTeam = 'invocation-override';
    markSignInWelcomeSeen(client);
    expect(readGlobalConfigFile(path)).toMatchObject({
      currentTeam: 'saved-team',
      usedBefore: false,
      loginWelcomeSeen: true,
    });
    expect(client.config.loginWelcomeSeen).toBe(true);
    expect(canShowSignInWelcome(client)).toBe(false);
  });
  it('does not turn cosmetic persistence failure into login failure', () => {
    const path = getConfigFilePath();
    rmSync(path, { force: true });
    mkdirSync(path, { recursive: true });
    try {
      expect(() => markSignInWelcomeSeen(client)).not.toThrow();
      expect(client.config.loginWelcomeSeen).toBe(true);
    } finally {
      rmSync(path, { recursive: true, force: true });
    }
  });
  it.each([
    ['node', 'vc', 'api', '/v2/user'],
    ['node', 'vc', '--scope', 'team-explicit', 'api', '/v2/user'],
  ])('keeps inline machine-output login quiet: %j', (...argv) => {
    Object.assign(client, { argv });
    expect(canShowSignInWelcome(client)).toBe(false);
  });
});
