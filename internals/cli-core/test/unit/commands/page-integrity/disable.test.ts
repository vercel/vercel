import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { help, type Command } from '../../../../src/commands/help';
import pageIntegrity from '../../../../src/commands/page-integrity';
import { pageIntegrityCommand } from '../../../../src/commands/page-integrity/command';
import * as pageIntegrityApi from '../../../../src/util/page-integrity/api';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const base = '/v1/security/page-integrity';
const target = { teamId: 'team_dummy', projectId: 'schedules-test-project' };
const checkout = { match: 'path-to-regexp', value: '/checkout/:path*' };
const cart = { match: 'equals', value: '/cart' };

type Result = { code: number | void; stdout: string; stderr: string };
let config: Record<string, unknown>;
let configStatus: number;
// The project's own flag. It follows the config unless a test sets it.
let flagEnabled: boolean | undefined;
let putStatus: number;
let puts: Record<string, unknown>[];

function savedConfig(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    mode: 'report-only',
    enforcementScope: 'all',
    enforcePercentage: 0,
    enabledForPaths: [checkout, cart],
    newResourceBlockingPolicy: 'allow',
    allowUnsafeScriptSrcKeywords: false,
    omitScriptNonce: false,
    ...overrides,
  };
}

async function run(...args: string[]): Promise<Result> {
  const stdoutStart = client.stdout.getFullOutput().length;
  const stderrStart = client.stderr.getFullOutput().length;
  client.setArgv('page-integrity', 'disable', ...args);
  const code = await pageIntegrity(client);
  return {
    code,
    stdout: stripVTControlCharacters(
      client.stdout.getFullOutput().slice(stdoutStart)
    ),
    stderr: stripVTControlCharacters(
      client.stderr.getFullOutput().slice(stderrStart)
    ),
  };
}

describe('page-integrity disable', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('VERCEL_ORG_ID', undefined);
    vi.stubEnv('VERCEL_PROJECT_ID', undefined);
    client.stdout.isTTY = true;
    client.stdin.isTTY = true;
    config = savedConfig();
    configStatus = 200;
    flagEnabled = undefined;
    putStatus = 200;
    puts = [];
    useUser();
    useTeams(target.teamId);
    useProject({
      ...defaultProject,
      id: target.projectId,
      name: 'schedules-test',
      accountId: target.teamId,
      get security() {
        return {
          pageIntegrityEnabled: flagEnabled ?? Boolean(config.enabled),
        };
      },
    });
    client.cwd = setupUnitFixture('commands/schedules');
    client.scenario.get(`${base}/config`, (_req, res) => {
      if (configStatus !== 200) {
        res.status(configStatus).json({
          error: { code: 'not_found', message: 'Not available' },
        });
        return;
      }
      res.json(config);
    });
    client.scenario.put(`${base}/config`, (req, res) => {
      puts.push(req.body);
      if (putStatus !== 200) {
        res.status(putStatus).json({
          error: { code: 'conflict', message: 'Config was modified' },
        });
        return;
      }
      res.json({ ...config, ...req.body });
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('says what it turns off, asks, and keeps the paths', async () => {
    const running = run();
    await expect(client.stderr).toOutput(
      '? Disable page integrity monitoring? (y/N)'
    );
    client.stdin.write('y\n');
    const result = await running;
    expect(result.code).toBe(0);
    expect(result.stderr).toContain(
      `  Stops monitoring 2 paths.
  New scripts, headers, and connections are no longer recorded.
  The inventory and its approvals are kept.`
    );
    expect(result.stderr).not.toContain('Turns off blocking');
    expect(result.stderr).toContain(
      '✓ Disabled        page integrity monitoring\n  Blocking        Disabled\n'
    );
    expect(puts).toEqual([savedConfig({ enabled: false })]);
  });

  it('names the blocking it turns off and resets it', async () => {
    config = savedConfig({
      mode: 'enforce',
      enforcePercentage: 50,
      enforcementScope: 'preview',
      newResourceBlockingPolicy: 'block',
    });
    const running = run();
    await expect(client.stderr).toOutput(
      '? Disable page integrity monitoring? (y/N)'
    );
    client.stdin.write('y\n');
    const result = await running;
    expect(result.stderr).toContain(
      '  Turns off blocking (now 50% non-production).\n'
    );
    expect(puts[0]).toMatchObject({
      enabled: false,
      mode: 'report-only',
      enforcePercentage: 0,
      enforcementScope: 'preview',
      newResourceBlockingPolicy: 'block',
      enabledForPaths: [checkout, cart],
    });
  });

  it('changes nothing when the user says no', async () => {
    const running = run();
    await expect(client.stderr).toOutput(
      '? Disable page integrity monitoring? (y/N)'
    );
    client.stdin.write('n\n');
    const result = await running;
    expect(result.code).toBe(130);
    expect(result.stderr).toContain('Canceled');
    expect(puts).toEqual([]);
  });

  it('skips the preview and the question with --yes', async () => {
    const result = await run('--yes');
    expect(result.code).toBe(0);
    expect(result.stderr).not.toContain('Stops monitoring');
    expect(result.stderr).toMatch(/Project {9}.+\/schedules-test\n/);
    expect(result.stderr).toContain('✓ Disabled');
    expect(puts).toHaveLength(1);
  });

  it('needs --yes when it cannot ask', async () => {
    const result = await run('--json');
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      next: [
        {
          command: 'vercel page-integrity disable --yes',
          when: 'Disable without a prompt',
        },
      ],
    });
    expect(puts).toEqual([]);
  });

  it('returns the saved configuration as JSON', async () => {
    const result = await run('--yes', '--json');
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      configuration: {
        monitoring: { enabled: false, paths: [] },
        blocking: { enabled: false, percentage: 0, scope: 'all' },
      },
      outcome: 'disabled',
      next: [
        {
          command: 'vercel page-integrity status',
          when: 'Check Page Integrity status',
        },
      ],
    });
  });

  it('prints the project name on stdout when piped', async () => {
    client.stdout.isTTY = false;
    const result = await run('--yes');
    expect(result.stdout).toBe('schedules-test\n');
  });

  it('changes nothing when monitoring is already off', async () => {
    config = savedConfig({ enabled: false });
    const human = await run();
    expect(human.code).toBe(0);
    expect(human.stderr).toMatch(
      /Page integrity monitoring is already disabled for .+\/schedules-test\./
    );
    expect(JSON.parse((await run('--json')).stdout).outcome).toBe('unchanged');
    expect(puts).toEqual([]);
  });

  it('reports a project without Page Integrity', async () => {
    configStatus = 404;
    const result = await run('--yes', '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'page_integrity_not_available',
      data: { apiMessage: 'Not available' },
    });
  });

  it('asks to run again when the settings changed during the write', async () => {
    putStatus = 409;
    const result = await run('--yes', '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'conflict',
      message:
        'The Page Integrity settings changed while disabling. Run the command again.',
    });
  });

  it('rejects positional arguments', async () => {
    const result = await run('extra', '--json');
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'invalid_arguments',
      next: [{ command: 'vercel page-integrity disable --help' }],
    });
  });

  it('stops before showing anything when it cannot ask', async () => {
    client.stdin.isTTY = false;
    const result = await run();
    expect(result.code).toBe(2);
    expect(result.stderr).not.toContain('Project ');
    expect(result.stderr).toContain(
      'Disable without a prompt:\n    vercel page-integrity disable --yes'
    );
    expect(puts).toEqual([]);
  });

  it('says one path in the singular', async () => {
    config = savedConfig({ enabledForPaths: [checkout] });
    const running = run();
    await expect(client.stderr).toOutput(
      '? Disable page integrity monitoring? (y/N)'
    );
    client.stdin.write('n\n');
    expect((await running).stderr).toContain('  Stops monitoring 1 path.\n');
  });

  it('prints the project name on stdout when piped and already off', async () => {
    config = savedConfig({ enabled: false });
    client.stdout.isTTY = false;
    expect((await run()).stdout).toBe('schedules-test\n');
  });

  it('reports Page Integrity going away during the write', async () => {
    putStatus = 404;
    const result = await run('--yes', '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).reason).toBe(
      'page_integrity_not_available'
    );
  });

  it('says the outcome is unknown when the write loses its connection', async () => {
    vi.spyOn(pageIntegrityApi, 'updatePageIntegrityConfig').mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ETIMEDOUT' },
      })
    );
    const result = await run('--yes', '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'unknown_outcome',
      message:
        "Can't confirm whether disabling page integrity monitoring finished. The connection timed out.",
    });
  });

  it('reports a 400 on a write the user did not supply as an API error', async () => {
    putStatus = 400;
    const result = await run('--yes', '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).reason).toBe('api_error');
  });

  it('keeps the script-src settings it does not change', async () => {
    config = savedConfig({
      allowUnsafeScriptSrcKeywords: true,
      omitScriptNonce: true,
    });
    await run('--yes');
    expect(puts[0]).toMatchObject({
      allowUnsafeScriptSrcKeywords: true,
      omitScriptNonce: true,
    });
  });

  it('turns off a stored config that is on with no paths', async () => {
    config = savedConfig({ enabled: true, enabledForPaths: [] });
    const result = await run('--yes', '--json');
    expect(JSON.parse(result.stdout).outcome).toBe('disabled');
    expect(puts).toEqual([
      savedConfig({ enabled: false, enabledForPaths: [] }),
    ]);
  });

  it('stops when what it previewed changed while it was asking', async () => {
    const running = run();
    await expect(client.stderr).toOutput(
      '? Disable page integrity monitoring? (y/N)'
    );
    config = { ...config, mode: 'enforce', enforcePercentage: 100 };
    client.stdin.write('y\n');
    const result = await running;
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      'The Page Integrity settings changed while waiting for confirmation. Run the command again.'
    );
    expect(puts).toEqual([]);
  });

  it('sends the config again when the project flag is still on', async () => {
    config = savedConfig({ enabled: false });
    flagEnabled = true;
    const result = await run('--yes', '--json');
    expect(JSON.parse(result.stdout).outcome).toBe('disabled');
    expect(puts).toEqual([config]);
  });

  it('writes the settings as they are once the user confirms', async () => {
    const running = run();
    await expect(client.stderr).toOutput(
      '? Disable page integrity monitoring? (y/N)'
    );
    config = { ...config, newResourceBlockingPolicy: 'block' };
    client.stdin.write('y\n');
    expect((await running).code).toBe(0);
    expect(puts).toEqual([
      savedConfig({ enabled: false, newResourceBlockingPolicy: 'block' }),
    ]);
  });

  it('is documented in help', () => {
    const command: Command = pageIntegrityCommand;
    const disable = command.subcommands?.find(s => s.name === 'disable');
    const rendered = help(disable!, {
      columns: 120,
      parent: command,
      stream: { isTTY: false },
    });
    expect(rendered).toContain('vercel page-integrity disable [options]');
    expect(rendered).toContain('Stop monitoring and turn off blocking');
    expect(rendered).toContain('--yes');
  });

  it('records the command', async () => {
    client.telemetryEventStore.reset();
    await run('--yes');
    expect(client.telemetryEventStore.readonlyEvents).toContainEqual(
      expect.objectContaining({ key: 'subcommand:disable', value: 'disable' })
    );
  });
});
