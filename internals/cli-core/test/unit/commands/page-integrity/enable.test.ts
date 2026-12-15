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
const promo = { match: 'regex', value: '^/(promo|sale)/.*$' };

type Result = { code: number | void; stdout: string; stderr: string };
let config: Record<string, unknown>;
let configStatus: number;
// The project's own flag. It follows the config unless a test sets it.
let flagEnabled: boolean | undefined;
let putStatus: number;
let putError: Record<string, unknown>;
let puts: Record<string, unknown>[];

function savedConfig(overrides: Record<string, unknown> = {}) {
  return {
    enabled: false,
    mode: 'report-only',
    enforcementScope: 'all',
    enforcePercentage: 0,
    enabledForPaths: [],
    newResourceBlockingPolicy: 'allow',
    allowUnsafeScriptSrcKeywords: false,
    omitScriptNonce: false,
    ...overrides,
  };
}

async function run(...args: string[]): Promise<Result> {
  const stdoutStart = client.stdout.getFullOutput().length;
  const stderrStart = client.stderr.getFullOutput().length;
  client.setArgv('page-integrity', 'enable', ...args);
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

describe('page-integrity enable', () => {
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
    putError = {};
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
          error: {
            code: 'not_found',
            message: 'Page Integrity is not available for this team.',
          },
        });
        return;
      }
      res.json(config);
    });
    client.scenario.put(`${base}/config`, (req, res) => {
      puts.push(req.body);
      if (putStatus !== 200) {
        res.status(putStatus).json({ error: putError });
        return;
      }
      res.json({ ...config, ...req.body });
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('turns on report-only monitoring for the given paths', async () => {
    const result = await run(
      '--path',
      checkout.value,
      '--exact',
      cart.value,
      '--regex',
      promo.value
    );
    expect(result.code).toBe(0);
    expect(puts).toEqual([
      savedConfig({
        enabled: true,
        enabledForPaths: [checkout, cart, promo],
      }),
    ]);
    expect(result.stderr).toMatch(/Project {9}.+\/schedules-test\n/);
    expect(result.stderr).toContain(
      `✓ Enabled         page integrity monitoring
  Paths           /checkout/:path*, /cart, ^/(promo|sale)/.*$
  Blocking        Disabled (resources are recorded, not blocked)

  See what it finds once traffic arrives:
    vercel page-integrity status
`
    );
    expect(result.stdout).toBe('');
  });

  it('prints the project name on stdout when piped', async () => {
    client.stdout.isTTY = false;
    const result = await run('--path', checkout.value);
    expect(result.stdout).toBe('schedules-test\n');
  });

  it('returns the saved configuration as JSON', async () => {
    const result = await run('--path', checkout.value, '--json');
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      configuration: {
        monitoring: { enabled: true, paths: [checkout] },
        blocking: { enabled: false, percentage: 0, scope: 'all' },
      },
      outcome: 'enabled',
      next: [
        {
          command: 'vercel page-integrity status',
          when: 'See what it finds once traffic arrives',
        },
      ],
    });
  });

  it('keeps the stored settings the API would otherwise reset', async () => {
    config = savedConfig({
      enforcementScope: 'preview',
      newResourceBlockingPolicy: 'block',
      allowUnsafeScriptSrcKeywords: true,
      omitScriptNonce: true,
    });
    await run('--path', checkout.value);
    expect(puts[0]).toMatchObject({
      enforcementScope: 'preview',
      newResourceBlockingPolicy: 'block',
      allowUnsafeScriptSrcKeywords: true,
      omitScriptNonce: true,
      enforcePercentage: 0,
      mode: 'report-only',
    });
  });

  it('changes nothing when monitoring is already on', async () => {
    config = savedConfig({ enabled: true, enabledForPaths: [checkout, cart] });
    const human = await run();
    expect(human.code).toBe(0);
    expect(human.stderr).toMatch(
      /Page integrity monitoring is already enabled for .+\/schedules-test \(2 paths\)\.\n/
    );
    expect(JSON.parse((await run('--json')).stdout)).toMatchObject({
      outcome: 'unchanged',
      next: [{ command: 'vercel page-integrity status' }],
    });
    expect(puts).toEqual([]);
  });

  it('fails when the passed paths differ from the monitored ones', async () => {
    config = savedConfig({ enabled: true, enabledForPaths: [checkout, cart] });
    const human = await run('--path', '/other');
    expect(human.code).toBe(1);
    expect(human.stderr).toContain(
      "Can't enable page integrity monitoring with these paths. Monitoring is already enabled with different paths."
    );
    const json = await run('--path', '/other', '--json');
    expect(json.code).toBe(1);
    expect(JSON.parse(json.stdout)).toMatchObject({
      status: 'error',
      reason: 'paths_not_applied',
      data: { paths: [checkout, cart] },
      next: [{ command: 'vercel page-integrity status' }],
    });
    expect(puts).toEqual([]);
  });

  it('sends the config again when the project flag is still off', async () => {
    config = savedConfig({
      enabled: true,
      mode: 'enforce',
      enforcePercentage: 50,
      enabledForPaths: [checkout, cart],
    });
    flagEnabled = false;
    const result = await run();
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('✓ Enabled');
    expect(result.stderr).toMatch(/Blocking\s+50%\n/);
    expect(puts).toEqual([config]);
  });

  it('points a flag error to the command it was for', async () => {
    const result = await run('--path', '--json');
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout).next).toEqual([
      { command: 'vercel page-integrity enable --help' },
    ]);
  });

  it('needs a path when none are saved', async () => {
    const result = await run('--json');
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'invalid_arguments',
      message: 'Pass at least one --path, --exact, or --regex to monitor.',
    });
    expect(puts).toEqual([]);
  });

  describe('with saved paths and no --path', () => {
    beforeEach(() => {
      config = savedConfig({ enabledForPaths: [checkout, cart] });
    });

    it('shows the saved paths and enables them once confirmed', async () => {
      const running = run();
      await expect(client.stderr).toOutput(
        '? Enable page integrity monitoring? (y/N)'
      );
      client.stdin.write('y\n');
      const result = await running;
      expect(result.code).toBe(0);
      expect(result.stderr).toContain(
        `reusing the 2 paths saved from when monitoring was last on:
    /checkout/:path*
    /cart (exact)
  New scripts, headers, and connections will be recorded, not blocked.`
      );
      expect(puts[0]).toMatchObject({
        enabled: true,
        enabledForPaths: [checkout, cart],
      });
    });

    it('writes the settings as they are once the user confirms', async () => {
      const running = run();
      await expect(client.stderr).toOutput(
        '? Enable page integrity monitoring? (y/N)'
      );
      config = { ...config, newResourceBlockingPolicy: 'block' };
      client.stdin.write('y\n');
      expect((await running).code).toBe(0);
      expect(puts[0]).toMatchObject({
        enabled: true,
        enabledForPaths: [checkout, cart],
        newResourceBlockingPolicy: 'block',
      });
    });

    it('stops when the saved paths changed while it was asking', async () => {
      const running = run();
      await expect(client.stderr).toOutput(
        '? Enable page integrity monitoring? (y/N)'
      );
      config = { ...config, enabledForPaths: [promo] };
      client.stdin.write('y\n');
      const result = await running;
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(
        'The Page Integrity settings changed while waiting for confirmation. Run the command again.'
      );
      expect(puts).toEqual([]);
    });

    it('changes nothing when the user says no', async () => {
      const running = run();
      await expect(client.stderr).toOutput(
        '? Enable page integrity monitoring? (y/N)'
      );
      client.stdin.write('n\n');
      const result = await running;
      expect(result.code).toBe(130);
      expect(result.stderr).toContain('Canceled');
      expect(puts).toEqual([]);
    });

    it('skips the question and the preview with --yes', async () => {
      const result = await run('--yes');
      expect(result.code).toBe(0);
      expect(result.stderr).not.toContain('reusing');
      expect(result.stderr).toContain('✓ Enabled');
      expect(puts).toHaveLength(1);
    });

    it('asks a non-interactive run to name the paths or pass --yes', async () => {
      config = savedConfig({ enabledForPaths: [checkout, cart, promo] });
      const result = await run('--json');
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        status: 'action_required',
        reason: 'missing_arguments',
        message:
          'Pass --path, --exact, or --regex to choose what to monitor, or --yes to reuse the saved paths.',
        data: { paths: [checkout, cart, promo] },
        next: [
          {
            command: 'vercel page-integrity enable --yes',
            when: 'Reuse the saved paths',
          },
        ],
      });
      expect(puts).toEqual([]);
    });

    it('keeps the saved paths out of the message and the suggested command', async () => {
      config = savedConfig({ enabledForPaths: [promo] });
      const { message, next } = JSON.parse((await run('--json')).stdout);
      expect(JSON.stringify({ message, next })).not.toContain('promo');
    });

    it('lists the saved paths above the error without --json', async () => {
      client.stdin.isTTY = false;
      config = savedConfig({ enabledForPaths: [checkout, cart] });
      const result = await run();
      expect(result.code).toBe(2);
      expect(result.stderr).toMatch(
        /\/checkout\/:path\*\n\s+\/cart \(exact\)\n[\s\S]*--yes to reuse/
      );
    });

    it('reuses the saved paths with --yes when it cannot ask', async () => {
      client.stdin.isTTY = false;
      const result = await run('--yes');
      expect(result.code).toBe(0);
      expect(puts[0]).toMatchObject({
        enabled: true,
        enabledForPaths: [checkout, cart],
      });
    });
  });

  it('turns on a stored config that is on with no paths', async () => {
    config = savedConfig({ enabled: true, enabledForPaths: [] });
    const result = await run('--exact', cart.value);
    expect(result.code).toBe(0);
    expect(puts[0]).toMatchObject({ enabled: true, enabledForPaths: [cart] });
  });

  it('counts passing the stored paths again as already enabled', async () => {
    config = savedConfig({ enabled: true, enabledForPaths: [checkout, cart] });
    const result = await run('--exact', cart.value, '--path', checkout.value);
    expect(result.stderr).toContain('already enabled');
    expect(result.code).toBe(0);
    expect(puts).toEqual([]);
  });

  it('says the outcome is unknown when the write gets a server error', async () => {
    putStatus = 502;
    putError = { code: 'internal_server_error', message: 'Bad gateway' };
    const result = await run('--path', checkout.value, '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'unknown_outcome',
      message:
        "Can't confirm whether enabling page integrity monitoring finished. The API returned an error (502).",
      data: { remote: 'unknown' },
      retryable: false,
    });
  });

  it.each([
    [['--path', 'checkout'], '--path must start with /. Got "checkout".'],
    [['extra'], 'Page Integrity enable does not accept positional arguments.'],
    [['--limit', '5'], 'unknown or unexpected option: --limit'],
  ])('rejects %j before sending anything', async (args, message) => {
    const result = await run(...args, '--json');
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'invalid_arguments',
      message: expect.stringContaining(message),
      next: [{ command: 'vercel page-integrity enable --help' }],
    });
    expect(puts).toEqual([]);
  });

  it('reports a project without Page Integrity', async () => {
    configStatus = 404;
    const result = await run('--path', checkout.value, '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'page_integrity_not_available',
      message: "Page Integrity isn't available for this project.",
      data: { apiMessage: 'Page Integrity is not available for this team.' },
    });
    expect(puts).toEqual([]);
  });

  it('reports Page Integrity going away during the write', async () => {
    putStatus = 404;
    putError = { code: 'not_found', message: 'Unable to find project' };
    const result = await run('--path', checkout.value, '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'page_integrity_not_available',
      data: { apiMessage: 'Unable to find project' },
    });
  });

  it('points to a Priority project when the API refuses to turn it on', async () => {
    putStatus = 403;
    putError = {
      code: 'priority_project_required',
      message: 'Page Integrity requires a Priority project.',
    };
    const result = await run('--path', checkout.value);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      'Page Integrity requires a Priority project.'
    );
    expect(result.stderr).toMatch(/vercel project buy priority schedules-test/);
  });

  it('reports an invalid pattern from the API as a usage error', async () => {
    putStatus = 400;
    putError = {
      code: 'bad_request',
      message: 'Invalid path pattern: Unbalanced pattern at 15',
    };
    const result = await run('--path', '/checkout/:path(', '--json');
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'invalid_arguments',
      message: "Couldn't enable page integrity monitoring.",
      data: { apiMessage: 'Invalid path pattern: Unbalanced pattern at 15' },
    });
  });

  it('asks to run again when the settings changed during the write', async () => {
    putStatus = 409;
    putError = { code: 'conflict', message: 'Config was modified' };
    const result = await run('--path', checkout.value, '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).reason).toBe('conflict');
  });

  it('leaves out the suggested command when a saved path is not safe to print', async () => {
    config = savedConfig({
      enabledForPaths: [{ match: 'regex', value: '^/a\u001b[2J$' }],
    });
    const result = await run('--json');
    expect(result.code).toBe(2);
    const error = JSON.parse(result.stdout);
    expect(error.next).toEqual([
      {
        command: 'vercel page-integrity enable --yes',
        when: 'Reuse the saved paths',
      },
    ]);
    expect(error.data.paths).toEqual(config.enabledForPaths);
    expect(error.message).not.toContain('\u001b');
  });

  it('reports a failed read of the settings', async () => {
    configStatus = 500;
    const result = await run('--path', checkout.value, '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'api_error',
      message: "Couldn't enable page integrity monitoring.",
    });
    expect(puts).toEqual([]);
  });

  it('reports the Priority refusal on write as JSON', async () => {
    putStatus = 403;
    putError = {
      code: 'priority_project_required',
      message: 'Page Integrity requires a Priority project.',
    };
    const result = await run('--path', checkout.value, '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'error',
      reason: 'plan_upgrade_required',
      message: expect.stringContaining(
        'Page Integrity requires a Priority project.'
      ),
      retryable: false,
      userActionRequired: true,
      next: [
        {
          command: expect.stringMatching(
            /^vercel project buy priority schedules-test --scope /
          ),
        },
      ],
    });
  });

  it('reports the 402 the API now answers for a project that is not Priority', async () => {
    putStatus = 402;
    putError = {
      code: 'payment_required',
      message: 'Page Integrity requires a Priority project',
    };
    const result = await run('--path', checkout.value, '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'error',
      reason: 'plan_upgrade_required',
      userActionRequired: true,
      next: [
        {
          command: expect.stringMatching(
            /^vercel project buy priority schedules-test --scope /
          ),
        },
      ],
    });
  });

  // The firewall helper for this refusal prints JSON and exits the process in
  // any non-interactive run. `run` resolving shows this path returns.
  it('reports the Priority refusal as text and returns when non-interactive without --json', async () => {
    putStatus = 403;
    putError = {
      code: 'priority_project_required',
      message: 'Page Integrity requires a Priority project.',
    };
    client.nonInteractive = true;
    try {
      const result = await run('--path', checkout.value);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(
        /Page Integrity requires a Priority project\.[\s\S]*vercel project buy priority schedules-test/
      );
    } finally {
      client.nonInteractive = false;
    }
  });

  it('ends a cut-off path list with the command that shows them all', async () => {
    const many = Array.from({ length: 6 }, (_, i) => `/p${i}`);
    const result = await run(...many.flatMap(p => ['--exact', p]));
    expect(result.stderr).toContain(
      '  Paths           /p0, /p1, /p2, /p3, /p4 and 1 more\n                  vercel page-integrity status --json\n'
    );
  });

  it('leaves out the optional hint when guidance is off', async () => {
    vi.stubEnv('VERCEL_GUIDANCE_DISABLED', '1');
    const result = await run('--path', checkout.value);
    expect(result.code).toBe(0);
    expect(result.stderr).not.toContain('See what it finds');
  });

  it('lists every saved path it is about to reuse', async () => {
    const saved = Array.from({ length: 7 }, (_, i) => ({
      match: 'equals',
      value: `/saved${i}`,
    }));
    config = savedConfig({ enabledForPaths: saved });
    const running = run();
    await expect(client.stderr).toOutput(
      '? Enable page integrity monitoring? (y/N)'
    );
    client.stdin.write('n\n');
    const result = await running;
    for (const path of saved)
      expect(result.stderr).toContain(`    ${path.value} (exact)\n`);
    expect(result.stderr).not.toContain('more');
  });

  it('says the outcome is unknown when the write loses its connection', async () => {
    vi.spyOn(pageIntegrityApi, 'updatePageIntegrityConfig').mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ECONNRESET' },
      })
    );
    const result = await run('--path', checkout.value, '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'unknown_outcome',
      message:
        "Can't confirm whether enabling page integrity monitoring finished. The connection was reset.",
      data: { remote: 'unknown' },
      retryable: false,
      next: [{ command: 'vercel page-integrity status' }],
    });
  });

  it('leaves a write that never connected to the network error handler', async () => {
    const error = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ENOTFOUND' },
    });
    vi.spyOn(pageIntegrityApi, 'updatePageIntegrityConfig').mockRejectedValue(
      error
    );
    await expect(run('--path', checkout.value, '--json')).rejects.toBe(error);
  });

  it.each([
    [
      'the response headers time out',
      Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'UND_ERR_HEADERS_TIMEOUT' },
      }),
      'The API took too long to respond.',
    ],
    [
      'the response body times out',
      Object.assign(new TypeError('terminated'), {
        cause: { code: 'UND_ERR_BODY_TIMEOUT' },
      }),
      'The API took too long to respond.',
    ],
    [
      'the request is aborted',
      Object.assign(new Error('This operation was aborted'), {
        name: 'AbortError',
      }),
      'The request was canceled before the API responded.',
    ],
  ])('says the outcome is unknown when %s', async (_name, error, cause) => {
    vi.spyOn(pageIntegrityApi, 'updatePageIntegrityConfig').mockRejectedValue(
      error
    );
    const result = await run('--path', checkout.value, '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      reason: 'unknown_outcome',
      message: `Can't confirm whether enabling page integrity monitoring finished. ${cause}`,
      next: [{ command: 'vercel page-integrity status' }],
    });
  });

  it('documents the path flags in help', () => {
    const command: Command = pageIntegrityCommand;
    const enable = command.subcommands?.find(s => s.name === 'enable');
    const rendered = help(enable!, {
      columns: 120,
      parent: command,
      stream: { isTTY: false },
    });
    expect(rendered).toContain('vercel page-integrity enable [options]');
    for (const flag of [
      '--path <PATTERN>',
      '--exact <PATH>',
      '--regex <REGEX>',
    ]) {
      expect(rendered).toContain(flag);
    }
  });

  it('records the command and redacts the paths', async () => {
    client.telemetryEventStore.reset();
    await run('--path', checkout.value, '--exact', cart.value);
    const events = client.telemetryEventStore.readonlyEvents;
    expect(events).toContainEqual(
      expect.objectContaining({ key: 'subcommand:enable', value: 'enable' })
    );
    expect(events).toContainEqual(
      expect.objectContaining({ key: 'option:path', value: '[REDACTED]' })
    );
    expect(JSON.stringify(events)).not.toContain('/checkout');
  });
});
