import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ApplyError,
  PlanConflictError,
  applyPlan,
  applySetupPlan,
  buildSetupPlan,
  planChanges,
} from '../src/apply';
import { listReceipts, revertReceipt, writeReceipt } from '../src/backups';
import { mergeJson, mergeToml } from '../src/config-files';
import { load } from 'js-yaml';
import type { CodingAgent } from '../src/types';

let home: string;
// File modes are POSIX-only.
const posix = process.platform !== 'win32';

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agent-setup-'));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const fakeAgent = (path: () => string): CodingAgent => ({
  id: 'fake',
  displayName: 'Fake',
  detect: async () => true,
  configPath: path,
  buildPlan: ctx => ({
    fileChanges: [
      {
        path: path(),
        label: 'Fake settings',
        format: 'json',
        mode: 0o600,
        transform: current => mergeJson(current, { apiKey: ctx.apiKey }),
      },
    ],
    envExports: [],
    notes: ['Restart Fake.'],
  }),
});

describe('buildSetupPlan', () => {
  it('composes extra changes into the same file as the agent', async () => {
    const path = join(home, 'fake.json');
    const plan = await buildSetupPlan(
      [fakeAgent(() => path)],
      { apiKey: 'vck_1', home },
      [],
      {
        extraChanges: [
          {
            path,
            label: 'Fake MCP servers',
            format: 'json',
            kind: 'mcp',
            owner: 'Fake',
            transform: current => mergeJson(current, { mcp: { a: {} } }),
          },
        ],
      }
    );
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0].kinds).toEqual(['gateway', 'mcp']);
    expect(JSON.parse(plan.changes[0].next!)).toEqual({
      apiKey: 'vck_1',
      mcp: { a: {} },
    });
    expect(plan.notes[0].notes).toEqual(['Restart Fake.']);
  });
});

const envAgent = (
  id: string,
  exports: string[],
  retired: string[] = []
): CodingAgent => ({
  id,
  displayName: id,
  docsUrl: `https://vercel.com/docs/ai-gateway/coding-agents/${id}`,
  detect: async () => true,
  configPath: () => '',
  buildPlan: ctx => ({
    fileChanges: [],
    envExports: exports.map(name => ({ name, value: ctx.apiKey })),
    retiredEnv: retired,
    notes: [],
  }),
});

const DESKTOP_ITEM = {
  service: 'Vercel AI Gateway',
  account: 'vercel-desktop-key',
};
const SENTENCE =
  '# Managed by `vercel ai-gateway setup` — safe to remove this block.';
const block = (...lines: string[]) =>
  [
    '# >>> vercel ai-gateway >>>',
    SENTENCE,
    ...lines,
    '# <<< vercel ai-gateway <<<',
  ].join('\n');
const lookup = (account: string, fish = false) => {
  const cmd = `/usr/bin/security find-generic-password -s 'Vercel AI Gateway' -a '${account}' -w 2>/dev/null`;
  return fish ? `(${cmd})` : `"$(${cmd})"`;
};
const rcPlan = async (
  agents: CodingAgent[],
  ctx: Record<string, unknown> = {},
  rc = '.zshrc'
) => {
  const plan = await buildSetupPlan(agents, {
    apiKey: 'vck_1',
    home,
    shellRcOverride: join(home, rc),
    ...ctx,
  });
  return plan.changes.find(change => change.kinds.includes('environment'));
};

describe('shell environment block', () => {
  it('reads each Keychain item once with cached reads', async () => {
    const change = await rcPlan([envAgent('a', ['ONE', 'TWO'])], {
      useKeychain: true,
      keychain: DESKTOP_ITEM,
      cachedKeychainReads: true,
    });
    expect(change?.next).toBe(
      `${block(
        `[ -n "\${_VERCEL_DESKTOP_KEY-}" ] && [ -z "\${TMUX-}" ] || export _VERCEL_DESKTOP_KEY=${lookup('vercel-desktop-key')}`,
        'export ONE="$_VERCEL_DESKTOP_KEY"',
        'export TWO="$_VERCEL_DESKTOP_KEY"'
      )}\n`
    );
  });

  it('writes cached reads in fish syntax', async () => {
    const change = await rcPlan(
      [envAgent('a', ['ONE'])],
      { useKeychain: true, cachedKeychainReads: true },
      'config.fish'
    );
    expect(change?.next).toContain(
      `test -n "$_VERCEL_AI_GATEWAY_KEY"; and not set -q TMUX; or set -gx _VERCEL_AI_GATEWAY_KEY ${lookup('vercel-ai-gateway', true)}\nset -gx ONE $_VERCEL_AI_GATEWAY_KEY`
    );
  });

  it('turns a cached block back into lookups without cached reads', async () => {
    await writeFile(
      join(home, '.zshrc'),
      `${block(
        `[ -n "\${_VERCEL_DESKTOP_KEY-}" ] && [ -z "\${TMUX-}" ] || export _VERCEL_DESKTOP_KEY=${lookup('vercel-desktop-key')}`,
        'export KEPT="$_VERCEL_DESKTOP_KEY"'
      )}\n`
    );
    const change = await rcPlan([envAgent('a', ['ONE'])], {
      useKeychain: true,
      keychain: DESKTOP_ITEM,
    });
    expect(change?.next).toBe(
      `${block(`export ONE=${lookup('vercel-desktop-key')}`, `export KEPT=${lookup('vercel-desktop-key')}`)}\n`
    );
  });

  it.each([
    false,
    true,
  ])("keeps filling another host's cached item (fish: %s)", async fish => {
    const rc = fish ? 'config.fish' : '.zshrc';
    const desktopCache = fish
      ? `test -n "$_VERCEL_DESKTOP_KEY"; and not set -q TMUX; or set -gx _VERCEL_DESKTOP_KEY ${lookup('vercel-desktop-key', true)}`
      : `[ -n "\${_VERCEL_DESKTOP_KEY-}" ] && [ -z "\${TMUX-}" ] || export _VERCEL_DESKTOP_KEY=${lookup('vercel-desktop-key')}`;
    const set = (name: string, value: string) =>
      fish ? `set -gx ${name} ${value}` : `export ${name}=${value}`;
    const ref = (name: string) => (fish ? `$${name}` : `"$${name}"`);
    await writeFile(
      join(home, rc),
      `${block(desktopCache, set('KEPT', ref('_VERCEL_DESKTOP_KEY')))}\n`
    );
    const cached = await rcPlan(
      [envAgent('a', ['ONE'])],
      { useKeychain: true, cachedKeychainReads: true },
      rc
    );
    expect(cached?.next).toContain(
      `${desktopCache}\n${set('ONE', ref('_VERCEL_AI_GATEWAY_KEY'))}\n${set('KEPT', ref('_VERCEL_DESKTOP_KEY'))}`
    );
    const uncached = await rcPlan(
      [envAgent('a', ['ONE'])],
      { useKeychain: true },
      rc
    );
    expect(uncached?.next).toContain(
      set('KEPT', lookup('vercel-desktop-key', fish))
    );
  });

  it('takes retired variables out and keeps the rest of the block', async () => {
    await writeFile(
      join(home, '.zshrc'),
      `# mine\n\n${block("export OLD='x'", "export OTHER='y'")}\n`
    );
    const change = await rcPlan([envAgent('a', ['NEW'], ['OLD'])]);
    expect(change?.next).toBe(
      `# mine\n\n${block("export NEW='vck_1'", "export OTHER='y'")}\n`
    );
  });

  it('removes the block when a retired variable was all it held', async () => {
    await writeFile(
      join(home, '.zshrc'),
      `# mine\n\n${block("export OLD='x'")}\n`
    );
    const change = await rcPlan([envAgent('a', [], ['OLD'])]);
    expect(change?.next).toBe('# mine\n');
  });

  it('leaves the rc alone when it holds nothing retired', async () => {
    await writeFile(join(home, '.zshrc'), '# mine\n');
    expect(await rcPlan([envAgent('a', [], ['OLD'])])).toBeUndefined();
  });

  it("takes out other tools' blocks that export what setup now writes", async () => {
    await writeFile(
      join(home, '.zshrc'),
      "# >>> old-tool >>>\nexport ONE='stale'\n# <<< old-tool <<<\n# >>> other-tool >>>\nexport UNRELATED='1'\n# <<< other-tool <<<\n"
    );
    const kept = await rcPlan([envAgent('a', ['ONE'])]);
    expect(kept?.next).toContain("export ONE='stale'");
    const change = await rcPlan([envAgent('a', ['ONE'])], {
      legacyEnvBlocks: ['old-tool', 'other-tool'],
    });
    expect(change?.next).not.toContain('old-tool');
    expect(change?.next).toContain(
      "# >>> other-tool >>>\nexport UNRELATED='1'"
    );
  });

  it('lists every agent whose variables the rc holds', async () => {
    const change = await rcPlan([
      envAgent('a', ['ONE']),
      envAgent('b', [], ['OLD']),
      envAgent('c', []),
    ]);
    expect(change?.ownerIds).toEqual(['a', 'b']);
  });
});

describe('planChanges', () => {
  it('plans nothing for a null result on a missing file', async () => {
    const [change] = await planChanges([
      {
        path: join(home, 'absent.json'),
        label: 'Absent',
        format: 'json',
        owner: 'X',
        transform: () => null,
      },
    ]);
    expect(change.status).toBe('unchanged');
    expect(change.next).toBeNull();
  });

  it('refuses a change that would delete an existing file', async () => {
    const path = join(home, 'present.json');
    await writeFile(path, '{}');
    const [change] = await planChanges([
      { path, label: 'P', format: 'json', owner: 'X', transform: () => null },
    ]);
    expect(change.status).toBe('error');
  });
});

describe('plan errors', () => {
  const secret = 'vck_0123456789abcdef';
  const plan = (
    format: 'json' | 'toml' | 'yaml',
    contents: string,
    transform: (current: string | null) => string
  ) =>
    (async () => {
      const path = join(home, `config.${format}`);
      await writeFile(path, contents);
      const [change] = await planChanges([
        { path, label: 'C', format, owner: 'X', transform },
      ]);
      return change;
    })();

  it('says where a TOML file is broken without quoting it', async () => {
    const change = await plan('toml', `a = 1\nkey = "${secret}\n`, current =>
      mergeToml(current, { b: 2 })
    );
    expect(change.status).toBe('error');
    expect(change.error).toMatch(
      /^existing file is not valid TOML at line 2, column \d+$/
    );
    expect(change.error).not.toContain(secret);
  });

  it('says where a JSON file is broken without quoting it', async () => {
    const change = await plan(
      'json',
      `{\n  "key": "${secret}" x\n}\n`,
      current => mergeJson(current, { b: 2 })
    );
    expect(change.error).toMatch(
      /^existing file is not valid JSON( at line 2, column \d+)?$/
    );
    expect(change.error).not.toContain(secret);
  });

  it("reduces a parser's own error that reached the plan to where it failed", async () => {
    const change = await plan('yaml', `a: 1\nkey: "${secret}\n`, current => {
      load(current ?? '');
      return current ?? '';
    });
    expect(change.status).toBe('error');
    expect(change.error).toBe(
      'existing file is not valid YAML at line 3, column 1'
    );
  });

  it("keeps the package's own reasons as they are", async () => {
    const change = await plan('json', '{}', () => {
      throw new Error('"x y" can\'t be an MCP server name');
    });
    expect(change.error).toBe('"x y" can\'t be an MCP server name');
  });
});

describe('applySetupPlan', () => {
  it('writes, backs up, and returns a receipt that reverts the run', async () => {
    const created = join(home, 'created.json');
    const updated = join(home, 'updated.json');
    await writeFile(updated, '{"theme":"dark"}\n');
    const plan = await buildSetupPlan(
      [fakeAgent(() => created), fakeAgent(() => updated)],
      { apiKey: 'vck_1', home }
    );
    const { results, receipt } = await applySetupPlan(plan, {
      backup: { strategy: 'timestamped' },
      tool: { name: 'test' },
    });
    expect(results.map(r => r.action)).toEqual(['created', 'updated']);
    expect(results[1].backupPath).toMatch(
      /updated\.json\.\d{8}T\d{6}\.\d{3}Z\.bak$/
    );
    if (posix) expect((await stat(created)).mode & 0o777).toBe(0o600);
    expect(receipt.tool).toEqual({ name: 'test' });
    expect(receipt.entries.map(e => e.kinds)).toEqual([
      ['gateway'],
      ['gateway'],
    ]);

    const dir = join(home, 'receipts');
    await writeReceipt(dir, receipt);
    const [saved] = await listReceipts(dir);
    expect(saved.id).toBe(receipt.id);

    const reverted = await revertReceipt(saved);
    expect(reverted.conflicts).toEqual([]);
    expect(reverted.errors).toEqual([]);
    await expect(stat(created)).rejects.toThrow();
    expect(await readFile(updated, 'utf8')).toBe('{"theme":"dark"}\n');
  });

  it('leaves files edited after setup alone when reverting', async () => {
    const path = join(home, 'fake.json');
    const plan = await buildSetupPlan([fakeAgent(() => path)], {
      apiKey: 'k',
      home,
    });
    const { receipt } = await applySetupPlan(plan);
    await writeFile(path, '{"edited":true}');
    const result = await revertReceipt(receipt);
    expect(result.conflicts).toEqual([path]);
    expect(await readFile(path, 'utf8')).toBe('{"edited":true}');
  });

  it('refuses to revert from a sibling backup a later run replaced', async () => {
    const path = join(home, 'fake.json');
    await writeFile(path, '{}');
    const first = await applySetupPlan(
      await buildSetupPlan([fakeAgent(() => path)], { apiKey: 'a', home })
    );
    await applySetupPlan(
      await buildSetupPlan([fakeAgent(() => path)], { apiKey: 'b', home })
    );
    const result = await revertReceipt(first.receipt, { force: true });
    expect(result.errors[0].message).toMatch(/replaced by a later run/);
  });

  it('writes nothing when a file changed after planning', async () => {
    const path = join(home, 'fake.json');
    const plan = await buildSetupPlan([fakeAgent(() => path)], {
      apiKey: 'k',
      home,
    });
    await writeFile(path, '{"sneaky":true}');
    await expect(applySetupPlan(plan)).rejects.toBeInstanceOf(
      PlanConflictError
    );
    expect(await readFile(path, 'utf8')).toBe('{"sneaky":true}');
    const {
      results: [result],
    } = await applySetupPlan(plan, { overwriteConflicts: true });
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ apiKey: 'k' });
    expect(result.action).toBe('updated');
    expect(await readFile(result.backupPath!, 'utf8')).toBe('{"sneaky":true}');
  });

  it('applies over edits elsewhere in the file, but not to what it changes', async () => {
    const path = join(home, 'fake.json');
    await writeFile(path, '{\n  "theme": "dark",\n  "apiKey": "old"\n}\n');
    const plan = await buildSetupPlan([fakeAgent(() => path)], {
      apiKey: 'k',
      home,
    });
    await writeFile(path, '{\n  "theme": "light",\n  "apiKey": "old"\n}\n');
    await applySetupPlan(plan);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      theme: 'light',
      apiKey: 'k',
    });

    const again = await buildSetupPlan([fakeAgent(() => path)], {
      apiKey: 'k2',
      home,
    });
    await writeFile(path, '{\n  "theme": "light",\n  "apiKey": "mine"\n}\n');
    await expect(applySetupPlan(again)).rejects.toBeInstanceOf(
      PlanConflictError
    );
  });

  it('hands back the receipt for what it wrote when a later write fails', async () => {
    const created = join(home, 'created.json');
    const updated = join(home, 'updated.json');
    const blocker = join(home, 'blocker');
    await writeFile(updated, '{}');
    await writeFile(blocker, '');
    const plan = await buildSetupPlan(
      [fakeAgent(() => created), fakeAgent(() => updated)],
      { apiKey: 'k', home }
    );
    const error = await applySetupPlan(plan, {
      backup: { strategy: 'directory', dir: blocker },
    }).catch(e => e);
    expect(error).toBeInstanceOf(ApplyError);
    expect(error.receipt.entries.map((e: { path: string }) => e.path)).toEqual([
      created,
    ]);
    await revertReceipt(error.receipt);
    await expect(stat(created)).rejects.toThrow();
  });

  it('applyPlan writes like the CLI always has, with no conflict check', async () => {
    const path = join(home, 'fake.json');
    await writeFile(path, '{}');
    const plan = await buildSetupPlan([fakeAgent(() => path)], {
      apiKey: 'k',
      home,
    });
    await writeFile(path, '{"edited":true}');
    const [result] = await applyPlan(plan, { backup: true });
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ apiKey: 'k' });
    expect(result.backupPath).toBe(`${path}.bak`);
    expect(await readFile(`${path}.bak`, 'utf8')).toBe('{"edited":true}');
  });

  it('keeps no backup when backups are off', async () => {
    const path = join(home, 'fake.json');
    await writeFile(path, '{}');
    const plan = await buildSetupPlan([fakeAgent(() => path)], {
      apiKey: 'k',
      home,
    });
    const [result] = await applyPlan(plan, { backup: false });
    expect(result.backupPath).toBeUndefined();
    expect(await readdir(home)).toEqual(['fake.json']);
  });
});
