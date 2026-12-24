import { describe } from 'vitest';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import { answerTokenList } from './setup.ts';

// `vercel tokens ls` (src/commands/tokens/ls.ts): the user's tokens as a
// table and as JSON, and the `--next` cursor. Testserver can't list tokens,
// so a fault rule answers `GET /v6/user/tokens` (see setup.ts). Ports
// test/unit/commands/tokens/ls.test.ts.

const TOKENS_LIST = '/v6/user/tokens';

describe('tokens ls', () => {
  test('lists the tokens in a table', async ({ login, cli, proxy }) => {
    const { token } = await login();
    answerTokenList(proxy, {
      tokens: [{ id: token.id, name: 'CLI', type: 'classic', active: true }],
      pagination: { count: 1, next: null, prev: null },
    });

    const r = await cli.run(['tokens', 'ls'], { env: TELEMETRY_DEBUG_ENV });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/id\s+name\s+type\s+active/);
    expect(r.stderr).toMatch(
      new RegExp(`${token.id}\\s+CLI\\s+classic\\s+true`)
    );
    const [req] = r.requests.filter(q => q.path === TOKENS_LIST);
    expect(req?.query).toEqual({});
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'subcommand:list', value: 'ls' }]);
  });

  test('prints the tokens as JSON', async ({ login, cli, proxy }) => {
    await login();
    answerTokenList(proxy, { tokens: [], pagination: {} });

    const r = await cli.run(['tokens', 'ls', '--format', 'json']);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ tokens: [], pagination: {} });
  });

  test('continues from --next and prints the next command', async ({
    login,
    cli,
    proxy,
  }) => {
    const { token } = await login();
    answerTokenList(proxy, {
      tokens: [{ id: token.id, name: 'CLI', type: 'classic', active: true }],
      pagination: { next: 'cursor+two' },
    });

    const r = await cli.run([
      'tokens',
      'ls',
      '--limit',
      '5',
      '--next',
      'cursor+one',
    ]);
    expect(r.exitCode, r.stderr).toBe(0);
    const [req] = r.requests.filter(q => q.path === TOKENS_LIST);
    expect(req?.query).toEqual({ limit: '5', until: 'cursor+one' });
    expect(r.stderr).toContain("tokens ls --limit 5 --next 'cursor+two'");
  });
});
