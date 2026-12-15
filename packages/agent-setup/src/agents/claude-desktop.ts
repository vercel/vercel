import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathExists } from '../config-files';
import { bridgeOf, commandLine } from '../mcp/entries';
import { CODING_AGENT_DOCS_URL } from '../gateway';
import { ProxyRefusalError, aiGatewayLocalBinaryProblem } from '../local-proxy';
import type { CodingAgent, FileChange } from '../types';

/**
 * Claude Desktop (the macOS app) uses AI Gateway in its third-party mode: `deploymentMode` "3p" in
 * `Claude-3p/claude_desktop_config.json` opens it, and the profile `Claude-3p/configLibrary/_meta.json` applies
 * (`appliedId`, one of its `entries`) is `configLibrary/<id>.json`, holding the inference provider, its base URL and
 * how the app gets its key, beside the rest of the profile: `managedMcpServers`, `coworkEgressAllowedHosts`,
 * `claudeAiImport`, `organizationInstructions`. Its claude.ai sign-in is "1p", where the library is never read.
 *
 * Proxy mode writes a profile of its own (`CLAUDE_DESKTOP_PROFILE_ID`, a fixed id, so the files a move writes are a
 * fixed list) and applies it: a copy of the profile applied before, its inference settings replaced with AI Gateway
 * Local's `/claude-desktop` route and a credential helper, the installed `ai-gateway-local token claude-desktop`, so
 * the file holds no token. The profile applied before stays as it was, so Restore, or Vercel Desktop 1.0's Configure
 * (which writes only an entry named "Vercel" or "Kit"), switches back to it. Key mode is the app's own dialog.
 */

/** Where Claude Desktop keeps its third-party mode on macOS. */
export function claudeDesktop3pDir(home: string): string {
  return join(home, 'Library', 'Application Support', 'Claude-3p');
}

/** The id, and file name, of the profile proxy mode applies. Fixed, so a move's file list is too. */
export const CLAUDE_DESKTOP_PROFILE_ID = '956e832c-d02f-44e8-86b8-55b9f70cbfb8';

/** Its entry's name in Claude Desktop's list. Not "Vercel" or "Kit": Vercel Desktop 1.0 writes into those. */
export const CLAUDE_DESKTOP_PROFILE_NAME = 'Vercel Keyless';

/** The route AI Gateway serves Claude Desktop on, under its origin or AI Gateway Local's. */
export const CLAUDE_DESKTOP_ROUTE = '/claude-desktop';

/** AI Gateway Local's command that prints an agent's local token: Claude Desktop's credential helper. */
export const CLAUDE_DESKTOP_HELPER_ARGS = ['token', 'claude-desktop'];

const GATEWAY_BASE_URL = `https://ai-gateway.vercel.sh${CLAUDE_DESKTOP_ROUTE}`;

/**
 * Kit's connector in a third-party profile, as Desktop 1.0 wrote it: named `Vercel`, with its prompt before each
 * tool (none, since Kit asks the person itself for anything outside their grants, but always for approve_access,
 * which passes the person's yes along).
 */
export const CLAUDE_DESKTOP_CONNECTOR = 'Vercel';
const TOOL_POLICY = { '*': 'allow', approve_access: 'ask' };

/** Where the person's skills are, for Claude Desktop, which gets no skill files: Desktop 1.0's words. */
const SKILLS_INSTRUCTIONS =
  'The user\'s own skills are kept in Vercel (the "Vercel" connector) - what they mean by "my skills", ahead of the built-in ones. When a task might match one, call list_skills, then load_skill the match and follow it over your own approach. Don\'t bring them up otherwise.';

/** A server that is Kit's for Claude Desktop: a program run as `… mcp --agent claude-desktop …` (1.0's, or ours). */
export function isClaudeDesktopKit(server: unknown): boolean {
  if (!isRecord(server) || (server.transport ?? 'stdio') !== 'stdio')
    return false;
  const line = commandLine(server);
  const at = line ? line.indexOf('mcp', 1) : -1;
  return (
    !!line &&
    at !== -1 &&
    line[at + 1] === '--agent' &&
    line[at + 2] === 'claude-desktop'
  );
}

/** The program of AI Gateway Local's stdio bridge as setup writes it for Claude Desktop, or undefined. */
function ownBridgeCommand(server: unknown): string | undefined {
  if (!isRecord(server)) return undefined;
  const bridge = bridgeOf(commandLine(server));
  return bridge?.agent === 'claude-desktop' ? bridge.command : undefined;
}

/**
 * The profile with Kit's connectors (Desktop 1.0's or AI Gateway Local's bridge) replaced by the bridge `command`
 * runs, or taken out. The person's other connectors stay, in their order. Taken out, Kit's skills instructions go
 * too, while they're still these words: they name a connector that's gone.
 */
export function withClaudeDesktopKit(
  profile: Json,
  command: string | undefined
): Json {
  const servers = Array.isArray(profile.managedMcpServers)
    ? profile.managedMcpServers
    : [];
  const kept = servers.filter(server => !isClaudeDesktopKit(server));
  const next: Json = { ...profile };
  if (command) {
    kept.push({
      name: CLAUDE_DESKTOP_CONNECTOR,
      transport: 'stdio',
      command,
      args: ['mcp', '--agent', 'claude-desktop'],
      toolPolicy: TOOL_POLICY,
    });
    if (next.organizationInstructions === undefined) {
      next.organizationInstructions = SKILLS_INSTRUCTIONS;
    }
  } else if (next.organizationInstructions === SKILLS_INSTRUCTIONS) {
    delete next.organizationInstructions;
  }
  if (kept.length) next.managedMcpServers = kept;
  else delete next.managedMcpServers;
  return next;
}

/** A profile's text as this package writes it: keys sorted, as Desktop 1.0 writes them, so a second plan is a no-op. */
export function claudeDesktopProfileText(profile: Json): string {
  return text(
    Object.fromEntries(
      Object.keys(profile)
        .sort()
        .map(key => [key, profile[key]])
    )
  );
}

/**
 * The bridge Kit set up in Claude Desktop's claude.ai config (`mcpServers.kit`), when it's AI Gateway Local's: a move
 * gives the profile the same, so Kit is the same in either mode whichever was set up first.
 */
function claudeAiBridge(home: string): string | undefined {
  try {
    const config = object(
      readOrNull(
        join(
          home,
          'Library',
          'Application Support',
          'Claude',
          'claude_desktop_config.json'
        )
      ),
      'claude.ai settings'
    );
    const kit = isRecord(config.mcpServers) ? config.mcpServers.kit : undefined;
    return ownBridgeCommand(kit);
  } catch {
    return undefined;
  }
}

/** Web fetch and the Cowork shell reach any host, as with a claude.ai sign-in, unless the profile already says. */
const DEFAULT_EGRESS_HOSTS = ['*'];

/**
 * The files a move may write, as its status reads them: the mode, the list that applies the profile, the profile.
 * The move writes them in the reverse order (`plan`).
 */
export function claudeDesktopProxyFiles(home: string): string[] {
  const dir = claudeDesktop3pDir(home);
  return [
    join(dir, 'claude_desktop_config.json'),
    join(dir, 'configLibrary', '_meta.json'),
    join(dir, 'configLibrary', `${CLAUDE_DESKTOP_PROFILE_ID}.json`),
  ];
}

/** The profile a move writes and applies: `configLibrary/<CLAUDE_DESKTOP_PROFILE_ID>.json`. */
export function claudeDesktopProfileFile(home: string): string {
  return join(
    claudeDesktop3pDir(home),
    'configLibrary',
    `${CLAUDE_DESKTOP_PROFILE_ID}.json`
  );
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A JSON object from a Claude Desktop file, `{}` for none; refused, quoting nothing, when it isn't one. */
function object(current: string | null, label: string): Json {
  if (current === null || !current.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(current);
  } catch {
    value = undefined;
  }
  if (!isRecord(value)) {
    throw new ProxyRefusalError(
      'unreadable',
      `Claude Desktop's ${label} isn't a JSON object. Fix or remove it, then try again.`
    );
  }
  return value;
}

const text = (value: Json) => `${JSON.stringify(value, null, 2)}\n`;

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** The id `_meta.json` applies, when it names a file in the library (no path in it). */
function appliedId(meta: Json): string | undefined {
  const id = meta.appliedId;
  return typeof id === 'string' &&
    id &&
    !/[/\\]/.test(id) &&
    id !== '.' &&
    id !== '..'
    ? id
    : undefined;
}

/**
 * Another profile applied now, read when the plan is made, to copy into proxy mode's own: `profile` is undefined when
 * nothing else is applied (the app is on its claude.ai sign-in, or its own profile is applied already). `unreadable`
 * when that profile, or the list naming it, can't be read: nothing is copied then, and a note says so (a copy is only a
 * convenience: the inference settings are written either way).
 */
function appliedProfile(home: string): { profile?: Json; unreadable?: true } {
  const [config, meta] = claudeDesktopProxyFiles(home).map(readOrNull);
  try {
    if (object(config, 'settings').deploymentMode !== '3p') return {};
    const id = appliedId(object(meta, 'profile list'));
    if (!id || id === CLAUDE_DESKTOP_PROFILE_ID) return {};
    const raw = readOrNull(
      join(claudeDesktop3pDir(home), 'configLibrary', `${id}.json`)
    );
    return raw === null ? {} : { profile: object(raw, 'profile') };
  } catch {
    return { unreadable: true };
  }
}

/**
 * The settings a move replaces or drops: every `inference…` key, whatever the provider (gateway, Bedrock, Vertex), and
 * every `bootstrap…` key, since a bootstrap response overrides local settings, the inference ones among them, and its
 * headers can hold credentials.
 */
const isReplacedKey = (key: string) =>
  key.startsWith('inference') || key.startsWith('bootstrap');

function withoutInference(profile: Json): Json {
  return Object.fromEntries(
    Object.entries(profile).filter(([key]) => !isReplacedKey(key))
  );
}

export const claudeDesktop: CodingAgent = {
  id: 'claude-desktop',
  displayName: 'Claude Desktop',
  // AI Gateway's docs have no Claude Desktop page yet.
  docsUrl: CODING_AGENT_DOCS_URL,
  manualSetup: true,

  async detect(home) {
    const support = join(home, 'Library', 'Application Support');
    return (
      (await pathExists(join(support, 'Claude'))) ||
      (await pathExists(join(support, 'Claude-3p')))
    );
  },

  configPath(ctx) {
    return (
      ctx.overrides?.['claude-desktop'] ??
      join(claudeDesktop3pDir(ctx.home), 'claude_desktop_config.json')
    );
  },

  buildPlan(ctx) {
    return {
      fileChanges: [],
      envExports: [],
      actionRequired: true,
      notes: [
        'Claude Desktop keeps its provider settings in the app itself, so finish the setup there:',
        '1. In the menu bar, choose Help → Troubleshooting → Enable Developer Mode.',
        '2. Choose Developer → Configure Third-Party Inference…, and pick Gateway.',
        `3. Set the base URL to ${ctx.baseUrlOverride ?? GATEWAY_BASE_URL} and paste your AI Gateway key, then apply it.`,
        'Claude Desktop then uses AI Gateway instead of your claude.ai sign-in. The same dialog switches back.',
      ],
    };
  },

  proxy: {
    kind: 'files',
    route: CLAUDE_DESKTOP_ROUTE,
    files: claudeDesktopProxyFiles,
    unavailableReason: () =>
      process.platform === 'darwin'
        ? undefined
        : 'Claude Desktop moves onto AI Gateway Local on macOS only, for now.',
    plan({ home, baseUrl, binary }) {
      const [configPath, metaPath, profilePath] = claudeDesktopProxyFiles(home);
      const base = `${baseUrl}${CLAUDE_DESKTOP_ROUTE}`;
      // Read now, from the files the move doesn't write: the profile applied before, to copy, and Kit's bridge.
      const before = appliedProfile(home);
      const bridge = claudeAiBridge(home);
      const checkBinary = () => {
        const problem = binary
          ? aiGatewayLocalBinaryProblem(binary)
          : {
              message:
                "Claude Desktop gets its token from AI Gateway Local's installed program, and setup wasn't given its path.",
            };
        if (problem) throw new ProxyRefusalError('no-binary', problem.message);
        return binary as string;
      };
      const config: FileChange = {
        path: configPath,
        label: 'Claude Desktop settings',
        format: 'json',
        transform: current => {
          return text({ ...object(current, 'settings'), deploymentMode: '3p' });
        },
        notes: current => {
          let mode: unknown;
          try {
            mode = object(current, 'settings').deploymentMode;
          } catch {
            return [];
          }
          return mode === '3p'
            ? []
            : [
                "Claude Desktop leaves its claude.ai sign-in: it uses AI Gateway's models through your Vercel sign-in instead, and your claude.ai chats stay in that mode. Undoing the move switches it back.",
              ];
        },
      };
      const meta: FileChange = {
        path: metaPath,
        label: 'Claude Desktop profile list',
        format: 'json',
        transform: current => {
          const list = object(current, 'profile list');
          if (list.entries !== undefined && !Array.isArray(list.entries)) {
            throw new ProxyRefusalError(
              'unreadable',
              "Claude Desktop's profile list has entries that aren't a list. Fix or remove it, then try again."
            );
          }
          const entries = (
            Array.isArray(list.entries) ? list.entries : []
          ).filter(
            entry =>
              !(isRecord(entry) && entry.id === CLAUDE_DESKTOP_PROFILE_ID)
          );
          entries.push({
            id: CLAUDE_DESKTOP_PROFILE_ID,
            name: CLAUDE_DESKTOP_PROFILE_NAME,
          });
          return text({
            ...list,
            entries,
            appliedId: CLAUDE_DESKTOP_PROFILE_ID,
          });
        },
      };
      const profile: FileChange = {
        path: profilePath,
        label: 'Claude Desktop profile',
        format: 'json',
        // Owner-only: it carries the copied profile's connectors, and their env and headers.
        mode: 0o600,
        transform: current => {
          const helper = checkBinary();
          // A copy of another profile applied now (Desktop 1.0's, or the person's), even over the file an earlier move
          // wrote: switched back since, the person may have changed that one. Otherwise its own, when a move wrote it.
          const own = object(current, 'profile');
          const start =
            before.profile ?? (current !== null && current.trim() ? own : {});
          const copied = withoutInference(start);
          const next: Json = {
            ...(bridge ? withClaudeDesktopKit(copied, bridge) : copied),
            deploymentDisplayName:
              typeof start.deploymentDisplayName === 'string'
                ? start.deploymentDisplayName
                : 'Vercel',
            inferenceProvider: 'gateway',
            inferenceGatewayBaseUrl: base,
            inferenceCredentialKind: 'helper-script',
            inferenceCredentialHelper: helper,
            inferenceCredentialHelperArgs: CLAUDE_DESKTOP_HELPER_ARGS,
            inferenceCredentialHelperTtlSec: 3600,
          };
          // Unset, third-party mode refuses every web fetch. From a claude.ai sign-in, which has no list, all hosts, to
          // match it. A copied profile's list stays as it is, an empty one or none included: unset there means none.
          if (
            Object.keys(start).length === 0 &&
            next.coworkEgressAllowedHosts === undefined
          ) {
            next.coworkEgressAllowedHosts = DEFAULT_EGRESS_HOSTS;
          }
          // A new chat offers to bring over the person's claude.ai chats, once it finds any.
          if (next.claudeAiImport === undefined) {
            next.claudeAiImport = { enabled: true, bannerBehavior: 'detect' };
          }
          return claudeDesktopProfileText(next);
        },
        notes: () =>
          before.unreadable
            ? [
                "Claude Desktop's applied profile couldn't be read, so nothing from it (its connectors, web-fetch hosts and the rest) comes into the keyless profile.",
              ]
            : [],
      };
      // The profile first, then the list that applies it, then the mode that opens the list: a move that stops
      // partway never leaves Claude Desktop applying a profile that isn't there.
      return [profile, meta, config];
    },
    endpoint(docs) {
      const [config, meta, profile] = docs.map(doc =>
        isRecord(doc) ? doc : {}
      );
      if (config.deploymentMode !== '3p') return undefined;
      if (meta.appliedId !== CLAUDE_DESKTOP_PROFILE_ID) return undefined;
      if (profile.inferenceProvider !== 'gateway') return undefined;
      const url = profile.inferenceGatewayBaseUrl;
      return typeof url === 'string' ? url : undefined;
    },
  },
};
