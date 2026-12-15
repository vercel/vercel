import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import * as os from 'node:os';
import { delimiter, join, parse, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  collectSetupDiagnostics,
  renderSetupDiagnostics,
  type SetupDiagnosticsReport,
} from '../src/diagnostics';
import { SetupHistoryRecorder } from '../src/history/recorder';
import { resetSealingKeysForTests } from '../src/history/sealing';
import { appendSetupLog, setupLogDir } from '../src/log';
import { setupHistoryDir } from '../src/state';

vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, userInfo: vi.fn(actual.userInfo) };
});

process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
const posix = process.platform !== 'win32';
const gatewayKey = `vck_${'diagnostics'.repeat(2)}`;
let home: string;
let rc: string;
const env = {
  SHELL: '/bin/zsh',
  PATH: ['/home/jane/clients/acme-corp/bin', '/usr/bin'].join(delimiter),
};

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(os.tmpdir(), 'agent-setup-diag-')));
  process.env.VERCEL_AGENT_SETUP_DIR = join(home, 'state');
  rc = join(home, '.zshrc');
  await writeFile(
    rc,
    `# >>> vercel ai-gateway >>>\nexport OPENAI_API_KEY='sk-proj-notagatewaykey123456'\nexport AI_GATEWAY_API_KEY='${gatewayKey}'\n# <<< vercel ai-gateway <<<\n`
  );
  resetSealingKeysForTests();
});

afterEach(async () => {
  delete process.env.VERCEL_AGENT_SETUP_DIR;
  await rm(home, { recursive: true, force: true });
});

const collect = (extra: Record<string, unknown> = {}) =>
  collectSetupDiagnostics({ home, env, shellRcOverride: rc, ...extra });

const escaped = (text: string) => JSON.stringify(text).slice(1, -1);

function expectNoPath(text: string, path: string) {
  let form = path;
  for (let depth = 0; depth < 3; depth++) {
    expect(text).not.toContain(form);
    form = escaped(form);
  }
}

describe('collectSetupDiagnostics', () => {
  it('leaves out personal details unless asked, and shows paths from ~', async () => {
    const report = await collect();
    const json = JSON.stringify(report);
    expectNoPath(json, home);
    expect(json).not.toContain(gatewayKey);
    expect(json).not.toContain(os.hostname());
    expect(json).not.toContain('acme-corp');
    expect(report.machine).toEqual(
      expect.objectContaining({ platform: process.platform, shell: 'zsh' })
    );
    expect(report.shell.path).toBe(join('~', '.zshrc'));

    vi.mocked(os.userInfo).mockImplementationOnce(() => {
      throw new Error('no passwd entry');
    });
    const personal = await collect({ includePersonalDetails: true });
    expect(personal.machine).toMatchObject({
      hostname: os.hostname(),
      home,
      path: ['/home/jane/clients/acme-corp/bin', '/usr/bin'],
    });
    expect(personal.problems).toEqual([]);
    expect(personal.keychain.gatewayKeys).toMatchObject([
      { sources: [{ kind: 'shell', path: join('~', '.zshrc') }] },
    ]);
  });

  it('replaces the home directory with ~ in free text unless personal details are asked for', async () => {
    // A backslash in the name makes the JSON-escaped form differ from the plain one on POSIX too.
    const profile = join(home, 'Jane (1)\\Doe');
    await mkdir(profile, { recursive: true });
    const missing = await readFile(join(profile, 'missing')).then(
      () => '',
      (error: Error) => error.message
    );
    expect(missing).toContain(profile);
    const recorder = await SetupHistoryRecorder.open({
      dir: setupHistoryDir(profile),
      tool: { name: 'test' },
      operation: 'setup',
      summary: `Set up ${join(profile, '.codex')}`,
    });
    await recorder.commit(new Error(missing));
    await appendSetupLog(setupLogDir(profile), 'app', {
      op: 'apply',
      error: missing,
      data: { path: join(profile, '.codex', 'config.toml') },
    });
    const options = {
      home: profile,
      description: `Broke after ${profile}. Not ${profile}t or ${profile}.bak. Also ${escaped(escaped(profile))} and ${profile.split(sep).join('/')}`,
      host: { cwd: profile },
    };
    const report = await collect(options);
    expectNoPath(JSON.stringify(report), join(profile, sep));
    expectNoPath(renderSetupDiagnostics(report), join(profile, sep));
    expect(report.history[0].summary).toBe(`Set up ${join('~', '.codex')}`);
    expect(report.history[0].entries).toMatchObject([
      { error: missing.replace(profile, '~') },
    ]);
    expect(report.logs[0]).toContain(
      JSON.stringify(join('~', '.codex', 'config.toml'))
    );
    expect(report.host).toEqual({ cwd: '~' });
    expect(report.description).toBe(
      `Broke after ~. Not ${profile}t or ${profile}.bak. Also ~ and ~`
    );

    const personal = await collect({
      ...options,
      includePersonalDetails: true,
    });
    expect(personal.history[0].entries).toMatchObject([{ error: missing }]);
    expect(personal.logs[0]).toContain(
      JSON.stringify(join(profile, '.codex', 'config.toml'))
    );
    expect(personal.host).toEqual({ cwd: profile });
  });

  it.runIf(posix)(
    'replaces the home directory by its real path too',
    async () => {
      const link = join(home, 'link');
      await symlink(home, link);
      const report = await collect({
        home: `${link}/`,
        description: `${join(home, 'a')} and ${join(link, 'b')}`,
      });
      expect(report.description).toBe('~/a and ~/b');
    }
  );

  it.runIf(!posix)(
    'matches the home directory in any case on Windows',
    async () => {
      const report = await collect({
        description: `${home.toLowerCase()}\\a and ${home.toUpperCase()}/b`,
      });
      expect(report.description).toBe('~\\a and ~/b');
    }
  );

  it('leaves paths alone when home is the filesystem root', async () => {
    const report = await collect({
      home: parse(home).root,
      description: join(home, 'a'),
    });
    expect(report.description).toBe(join(home, 'a'));
  });

  it('judges each agent by its own config, and the shell block apart', async () => {
    await mkdir(join(home, '.codex'), { recursive: true });
    await writeFile(
      join(home, '.codex', 'config.toml'),
      '[model_providers.vercel]\nbase_url = "https://ai-gateway.vercel.sh/codex/v1"\n'
    );
    const report = await collect();
    const gateway = report.agents.filter(a => a.pointsAtGateway).map(a => a.id);
    expect(gateway).toEqual(['codex']);
    expect(report.agents.length).toBeGreaterThan(20);
    expect(report.shell).toMatchObject({ pointsAtGateway: false });
    expect(String(report.shell.managedBlock)).not.toContain('notagatewaykey');
  });

  it('scrubs the whole report, not only the rendered text', async () => {
    const recorder = await SetupHistoryRecorder.open({
      dir: setupHistoryDir(home),
      tool: { name: 'test' },
      operation: 'setup',
    });
    await recorder.commit(
      new Error('rejected sk-ant-api03-RealAnthropicKey0123456789')
    );
    await appendSetupLog(setupLogDir(home), 'app', {
      op: 'key',
      message: 'made one',
    });
    const report = await collect({
      description: 'Codex stopped working after I pasted hostsecret-123',
      host: {
        lastError: 'Bearer vck_abcdefghijklmnopqrstuvwxyz',
        account: { email: 'jane@acme.com' },
      },
      secrets: ['hostsecret-123'],
    });
    const json = JSON.stringify(report);
    for (const leak of [
      'RealAnthropicKey',
      'abcdefghijklmnop',
      'hostsecret-123',
    ]) {
      expect(json).not.toContain(leak);
    }
    expect(report.history).toHaveLength(1);
    expect(report.logs).toHaveLength(1);
    expect(report.host).toMatchObject({ account: { email: 'jane@acme.com' } });
    const text = renderSetupDiagnostics(report, ['made one']);
    expect(text).toContain('Codex stopped working');
    expect(text).not.toContain('made one');
  });
});

describe('renderSetupDiagnostics', () => {
  it('names the platform the report came from', () => {
    const report = {
      version: 1,
      id: 'r',
      generatedAt: '2026-10-27T10:00:00.000Z',
      machine: { platform: 'win32', osRelease: '10.0.22631', arch: 'x64' },
      agents: [],
      shell: {},
      keychain: {},
      history: [],
      logs: [],
      problems: [],
    } satisfies SetupDiagnosticsReport;
    expect(renderSetupDiagnostics(report)).toContain(
      '- Machine: Windows 10.0.22631 x64'
    );
  });
});
