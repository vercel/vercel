import { describe, expect, it } from 'vitest';
import { parse as tomlParse } from 'smol-toml';
import {
  mergeToml,
  removeTomlPaths,
  removeTomlTable,
  upsertTomlTable,
} from '../src/config-files';

describe('mergeToml', () => {
  it('edits assignments in place and keeps comments', () => {
    const current = '# my config\nmodel = "a"\n\n[tui]\nnotifications = true\n';
    const next = mergeToml(current, { model: 'b' });
    expect(next).toBe(
      '# my config\nmodel = "b"\n\n[tui]\nnotifications = true\n'
    );
  });
});

describe('upsertTomlTable', () => {
  const server = { command: 'kit', args: ['mcp'], env: { TOKEN: 't' } };

  it('appends a new table with its sub-tables', () => {
    const current = 'model = "gpt"\n';
    const next = upsertTomlTable(current, ['mcp_servers', 'kit'], server);
    expect(next.startsWith('model = "gpt"\n\n[mcp_servers.kit]\n')).toBe(true);
    expect(tomlParse(next)).toEqual({
      model: 'gpt',
      mcp_servers: { kit: server },
    });
  });

  it('writes a fresh file', () => {
    const next = upsertTomlTable(null, ['mcp_servers', 'kit'], server);
    expect(tomlParse(next)).toEqual({ mcp_servers: { kit: server } });
  });

  it('replaces the table in place, dropping stale keys and keeping its neighbors', () => {
    const current = [
      '# top',
      'model = "gpt"',
      '',
      '[mcp_servers.kit]',
      'url = "https://old.example"',
      '',
      '[mcp_servers.kit.http_headers]',
      'Authorization = "Bearer old"',
      '',
      '# the next table keeps its comment',
      '[mcp_servers.other]',
      'command = "o"',
      '',
    ].join('\n');
    const next = upsertTomlTable(current, ['mcp_servers', 'kit'], server);
    expect(tomlParse(next)).toEqual({
      model: 'gpt',
      mcp_servers: { kit: server, other: { command: 'o' } },
    });
    expect(next).toContain('# top');
    expect(next).toContain(
      '# the next table keeps its comment\n[mcp_servers.other]'
    );
    expect(next.indexOf('[mcp_servers.kit]')).toBeLessThan(
      next.indexOf('[mcp_servers.other]')
    );
  });

  it('leaves a file that already holds the table untouched', () => {
    const current = upsertTomlTable('# keep\n', ['mcp_servers', 'kit'], server);
    expect(upsertTomlTable(current, ['mcp_servers', 'kit'], server)).toBe(
      current
    );
  });

  it('handles quoted table names', () => {
    const next = upsertTomlTable(null, ['mcp_servers', 'my.server'], {
      command: 'x',
    });
    expect(tomlParse(next)).toEqual({
      mcp_servers: { 'my.server': { command: 'x' } },
    });
    const replaced = upsertTomlTable(next, ['mcp_servers', 'my.server'], {
      command: 'y',
    });
    expect(tomlParse(replaced)).toEqual({
      mcp_servers: { 'my.server': { command: 'y' } },
    });
  });

  it('falls back to a full rewrite when the table is an inline table', () => {
    const current = 'mcp_servers = { kit = { command = "old" } }\n';
    const next = upsertTomlTable(current, ['mcp_servers', 'kit'], {
      command: 'new',
    });
    expect(tomlParse(next)).toEqual({
      mcp_servers: { kit: { command: 'new' } },
    });
  });

  it('ends the table at an array-of-tables header', () => {
    const current =
      '# top\n[mcp_servers.kit]\ncommand = "old"\n\n[[profiles]]\nname = "p"\n';
    expect(
      upsertTomlTable(current, ['mcp_servers', 'kit'], { command: 'new' })
    ).toBe(current.replace('old', 'new'));
  });

  it('keeps CRLF line endings', () => {
    const current = 'model = "x"\r\n\r\n[other]\r\nk = 1\r\n';
    const added = upsertTomlTable(current, ['mcp_servers', 'kit'], server);
    const replaced = upsertTomlTable(added, ['mcp_servers', 'kit'], {
      command: 'new',
    });
    for (const next of [added, replaced]) {
      expect(next.replace(/\r\n/g, '')).not.toContain('\n');
    }
    expect(tomlParse(replaced)).toMatchObject({
      mcp_servers: { kit: { command: 'new' } },
    });
  });

  it('refuses invalid TOML', () => {
    expect(() => upsertTomlTable('= nope', ['a'], {})).toThrow(
      /not valid TOML/
    );
  });
});

describe('removeTomlTable', () => {
  it('removes the table and its sub-tables only', () => {
    const current = upsertTomlTable(
      'model = "gpt"\n\n[mcp_servers.other]\ncommand = "o"\n',
      ['mcp_servers', 'kit'],
      { command: 'kit', env: { A: '1' } }
    );
    const next = removeTomlTable(current, ['mcp_servers', 'kit']);
    expect(tomlParse(next!)).toEqual({
      model: 'gpt',
      mcp_servers: { other: { command: 'o' } },
    });
  });

  it('returns the file unchanged when the table is absent, and null for no file', () => {
    const current = 'model = "gpt"\n';
    expect(removeTomlTable(current, ['mcp_servers', 'kit'])).toBe(current);
    expect(removeTomlTable(null, ['mcp_servers', 'kit'])).toBeNull();
  });
});

describe('removeTomlTable layout', () => {
  it('keeps an explicit parent table and the comments when its last child goes', () => {
    const current =
      '# mine\nmodel = "gpt"\n\n[mcp_servers]\n\n[mcp_servers.kit]\ncommand = "k"\n';
    expect(removeTomlTable(current, ['mcp_servers', 'kit'])).toBe(
      '# mine\nmodel = "gpt"\n\n[mcp_servers]\n'
    );
  });

  it('leaves a single blank line where the table was', () => {
    const current =
      'model = "gpt"\n\n[mcp_servers.kit]\ncommand = "k"\n\n[tui]\nx = 1\n';
    expect(removeTomlTable(current, ['mcp_servers', 'kit'])).toBe(
      'model = "gpt"\n\n[tui]\nx = 1\n'
    );
  });
});

describe('removeTomlPaths', () => {
  it('removes a key from its table and keeps every other line', () => {
    const current =
      '# my config\nmodel = "x"\n\n[model_providers.vercel]\nname = "Vercel"\nenv_key = "AI_GATEWAY_API_KEY"\nbase_url = "https://ai-gateway.vercel.sh/v1"\n';
    expect(
      removeTomlPaths(current, [['model_providers', 'vercel', 'env_key']])
    ).toBe(
      '# my config\nmodel = "x"\n\n[model_providers.vercel]\nname = "Vercel"\nbase_url = "https://ai-gateway.vercel.sh/v1"\n'
    );
  });

  it('removes a whole table with its sub-tables', () => {
    const current =
      'model = "x"\n\n[mcp_servers.kit]\ncommand = "kit"\n\n[mcp_servers.kit.env]\nA = "1"\n\n[other]\nb = 2\n';
    const next = removeTomlPaths(current, [['mcp_servers', 'kit']]);
    expect(next).not.toContain('kit');
    expect(next).toContain('[other]\nb = 2');
  });

  it('removes a table written as dotted keys in its parent table', () => {
    const current =
      '[model_providers]\nvercel.env_key = "K"\nvercel.name = "V"\nother.name = "O"\n';
    expect(removeTomlPaths(current, [['model_providers', 'vercel']])).toBe(
      '[model_providers]\nother.name = "O"\n'
    );
  });

  it("keeps the next table's comment and leaves no doubled blank line", () => {
    const current =
      'model = "x"\n\n[model_providers.vercel.auth]\ncommand = "/usr/bin/security"\n\n# profiles\n[profiles.fast]\nmodel = "y"\n';
    expect(
      removeTomlPaths(current, [['model_providers', 'vercel', 'auth']])
    ).toBe('model = "x"\n\n# profiles\n[profiles.fast]\nmodel = "y"\n');
  });

  it('returns the same text when no path is present, and null for no file', () => {
    const current = 'model = "x"\n';
    expect(removeTomlPaths(current, [['model_providers', 'vercel']])).toBe(
      current
    );
    expect(removeTomlPaths(null, [['a']])).toBeNull();
  });

  it('falls back to a full rewrite for a value spanning several lines', () => {
    const current = 'keep = 1\ndrop = """\nline one\nline two\n"""\n';
    const next = removeTomlPaths(current, [['drop']]);
    expect(tomlParse(next as string)).toEqual({ keep: 1 });
  });

  it('falls back to a full rewrite for a dotted-key table spanning several lines', () => {
    const current =
      '[model_providers]\nvercel.notes = """\nmulti\nline\n"""\nvercel.auth.args = [\n  "a",\n  "b",\n]\nother.name = "O"\n';
    const next = removeTomlPaths(current, [['model_providers', 'vercel']]);
    expect(tomlParse(next as string)).toEqual({
      model_providers: { other: { name: 'O' } },
    });
  });

  it('keeps local dates and times and comments when removing a key or a table', () => {
    const head =
      '# dates\nday = 1979-05-27\nat = 07:32:00\nwhen = 1979-05-27T07:32:00\nstamp = 1979-05-27T07:32:00Z\n\n[model_providers.vercel]\nname = "Vercel"\n';
    expect(
      removeTomlPaths(`${head}env_key = "K"\n`, [
        ['model_providers', 'vercel', 'env_key'],
      ])
    ).toBe(head);
    expect(
      removeTomlPaths(`${head}\n[mcp_servers.kit]\ncommand = "k"\n`, [
        ['mcp_servers', 'kit'],
      ])
    ).toBe(head);
  });

  it('refuses a file that is not valid TOML', () => {
    expect(() => removeTomlPaths('a = = 1', [['a']])).toThrow(/not valid TOML/);
  });
});

describe('mergeToml', () => {
  it('writes an array of strings inline into an existing table', () => {
    const current = '# mine\n[model_providers.vercel]\nname = "Vercel"\n';
    const next = mergeToml(current, {
      model_providers: { vercel: { args: ['-w', "it's"] } },
    });
    expect(next).toBe(
      '# mine\n[model_providers.vercel]\nname = "Vercel"\nargs = ["-w", "it\'s"]\n'
    );
  });

  it('merges into tables a TOML parser handed back without a prototype', () => {
    const current = '[model_providers.vercel]\nname = "Vercel"\n';
    const next = mergeToml(current, {
      model_providers: { vercel: { base_url: 'https://x' } },
    });
    expect(next).toContain('name = "Vercel"');
    expect(next).toContain('base_url = "https://x"');
  });
});
