/**
 * Vercel Desktop 1.0's Kit writers, from vercel/vercel-desktop
 * `packages/agent-setup/src/kit/agents.ts` (a091100), so tests can run them after this
 * package's writes. 1.0 and Desktop 2.0's alpha are installed side by side for
 * dogfooding, and 1.0's Set Up can run on an agent the alpha set up.
 *
 * The Codex writer is copied as it is. The JSON writers set the entry as 1.0 does; 1.0
 * edits the file in place, and here it is written out again, which changes only layout.
 * Change these only to follow a change in 1.0.
 */

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const markers = (name: string, comment: string) =>
  [`${comment} >>> ${name} >>>`, `${comment} <<< ${name} <<<`] as const;

/** Replace or append a block between named markers. */
const setBlock = (text: string, body: string, name = 'kit', comment = '#') => {
  const [open, close] = markers(name, comment);
  const block = `${open}\n${body.trim()}\n${close}\n`;
  const re = new RegExp(`${escapeRe(open)}[\\s\\S]*?${escapeRe(close)}\\n?`);
  return re.test(text)
    ? text.replace(re, block)
    : `${text.trimEnd()}\n\n${block}`.trimStart();
};
/** Take a block out again. */
const dropBlock = (text: string, name: string, comment = '#') => {
  const [open, close] = markers(name, comment);
  return text
    .replace(
      new RegExp(`\\n*${escapeRe(open)}[\\s\\S]*?${escapeRe(close)}\\n?`),
      '\n'
    )
    .replace(/^\n+/, '');
};
/** A marked TOML table, replacing any unmarked copy (`codex mcp add`, a hand edit) - two would not parse. */
const setTomlTable = (
  text: string,
  header: string,
  body: string,
  name: string
) => {
  const bare = new RegExp(
    `^\\[${escapeRe(header)}\\][^\\n]*\\n?(?:(?!\\[|# (?:>>>|<<<) )[^\\n]*\\n?)*`,
    'm'
  );
  return setBlock(
    dropBlock(text, name).replace(bare, ''),
    `[${header}]\n${body}`,
    name
  );
};

export const DESKTOP_KIT = '/Users/someone/.config/kit/bin/kit';
export const desktopBridge = (agent: string) => ({
  command: DESKTOP_KIT,
  args: ['mcp', '--agent', agent, '--url', 'https://kit.vercel.sh'],
});

/** 1.0's Codex writer: `[mcp_servers.kit]` in its `kit-mcp` markers. */
export function desktopCodex(text: string): string {
  const { command, args } = desktopBridge('codex');
  const body = [
    `command = ${JSON.stringify(command)}`,
    `args = ${JSON.stringify(args)}`,
  ].join('\n');
  return setTomlTable(text, 'mcp_servers.kit', body, 'kit-mcp');
}

/** 1.0's Claude Code writer, on `.claude.json`. */
export function desktopClaudeCode(text: string): string {
  const data = text.trim() ? JSON.parse(text) : {};
  data.mcpServers = {
    ...data.mcpServers,
    kit: { type: 'stdio', ...desktopBridge('claude-code') },
  };
  return `${JSON.stringify(data, null, 2)}\n`;
}

/** 1.0's OpenCode writer, on `opencode.json`. */
export function desktopOpencode(text: string): string {
  const data = text.trim() ? JSON.parse(text) : {};
  const { command, args } = desktopBridge('opencode');
  data.mcp = {
    ...data.mcp,
    kit: { type: 'local', command: [command, ...args], enabled: true },
  };
  return `${JSON.stringify(data, null, 2)}\n`;
}

/** 1.0's fx writer, on `~/.fx/mcp.json`. */
export function desktopFx(text: string): string {
  const data = text.trim() ? JSON.parse(text) : {};
  const bridge = desktopBridge('fx');
  const { command, environment, url, headers, ...server } = data.mcp?.kit ?? {};
  void command;
  void url;
  void headers;
  data.mcp = {
    ...data.mcp,
    kit: {
      ...server,
      type: 'local',
      command: [bridge.command, ...bridge.args],
      enabled: true,
      environment: { ...environment, FX_MCP_PROTOCOL_VERSION: '2026-07-28' },
    },
  };
  return `${JSON.stringify(data, null, 2)}\n`;
}
