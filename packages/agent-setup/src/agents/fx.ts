import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { sameValue } from '../equal';
import type { CodingAgent } from '../types';
import { mergeJson, pathExists, removeJsonPaths } from '../config-files';
import { GATEWAY_API_KEY_ENV, codingAgentDocsUrl } from '../gateway';
import { ProxyRefusalError } from '../local-proxy';

/** The owner-only file in fx's folder that holds fx's local token, named by `gateway_endpoint.key_file`. */
export const FX_PROXY_KEY_FILE = 'vercel-ai-gateway-local.key';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The oldest fx that reads the `gateway_endpoint` setting. Assumed to be the next release after 0.0.20, which does
 * not have it: confirm it against the first fx release that does before relying on it.
 */
export const FX_GATEWAY_ENDPOINT_MIN_VERSION = '0.0.21';

/** `fx/<major>.<minor>.<patch>` at the start of a hit, not followed by more of a name or number. */
const BINARY_VERSION = /^fx\/(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?![0-9A-Za-z.])/;
/** Enough bytes after a hit for the longest version and the byte after it. */
const BINARY_VERSION_SPAN = 'fx/'.length + 3 * 6 + 2 + 1;
/** A byte before `fx/` that makes it part of a longer name or path (`libfx/`, `a.fx/`). */
const NAME_BYTE = /[A-Za-z0-9_./-]/;

/**
 * fx's version from the bytes of its binary, found as the `fx/<major>.<minor>.<patch>` string it holds, or
 * undefined when there is none or the binary names more than one version. Reads the bytes in place: only a few
 * bytes around each `fx/` are copied, so a large binary is never copied or turned into a string whole.
 */
export function fxVersionFromBinary(
  bytes: Uint8Array | ArrayBuffer
): string | undefined {
  const buf =
    bytes instanceof ArrayBuffer
      ? Buffer.from(bytes)
      : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found = new Set<string>();
  for (
    let at = buf.indexOf('fx/');
    at !== -1;
    at = buf.indexOf('fx/', at + 1)
  ) {
    if (at > 0 && NAME_BYTE.test(String.fromCharCode(buf[at - 1]))) continue;
    const match = BINARY_VERSION.exec(
      buf.subarray(at, at + BINARY_VERSION_SPAN).toString('latin1')
    );
    if (match) {
      found.add(`${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`);
      if (found.size > 1) return undefined;
    }
  }
  return found.size === 1 ? [...found][0] : undefined;
}

function versionParts(version: string): [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
  return match
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : undefined;
}

/**
 * Whether an fx of this version reads `gateway_endpoint` (FX_GATEWAY_ENDPOINT_MIN_VERSION or newer, by major,
 * minor, then patch). False for no version or one that is not `<major>.<minor>.<patch>`. A pre-release counts as
 * its release.
 */
export function fxSupportsGatewayEndpoint(
  version: string | undefined
): boolean {
  const have = version === undefined ? undefined : versionParts(version);
  const need = versionParts(FX_GATEWAY_ENDPOINT_MIN_VERSION)!;
  if (!have) return false;
  for (let i = 0; i < 3; i++) {
    if (have[i] !== need[i]) return have[i] > need[i];
  }
  return true;
}

/** fx's own rule for `gateway_endpoint.base_url`: http, 127.0.0.1 or [::1], a port from 1 to 65535, no path. */
const FX_BASE_URL =
  /^http:\/\/(127\.0\.0\.1|\[::1\]):(6553[0-5]|655[0-2][0-9]|65[0-4][0-9]{2}|6[0-4][0-9]{3}|[1-5][0-9]{4}|[1-9][0-9]{0,3})\/?$/;
/** fx's own rule for `gateway_endpoint.key_file`: a `.key` name in fx's folder. */
const FX_KEY_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}\.key$/;

/**
 * Whether `value` is a `gateway_endpoint` as a move writes it: exactly its two members, the move's key file and an
 * address fx takes. One with a member someone added is theirs too, so an undo never drops that member.
 */
function isMoveEndpoint(value: unknown): value is {
  base_url: string;
  key_file: string;
} {
  return (
    isObject(value) &&
    Object.keys(value).length === 2 &&
    value.key_file === FX_PROXY_KEY_FILE &&
    typeof value.base_url === 'string' &&
    FX_BASE_URL.test(value.base_url)
  );
}

/** `text` parsed as a JSON object, or undefined. */
function jsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * fx's settings after a move to `baseUrl`: `gateway_endpoint` set to exactly the move's two members, and everything
 * else as `current` has it. Throws a ProxyRefusalError for an address fx does not take or settings it can't read.
 */
function moveSettings(current: string | null, baseUrl: string): string {
  if (!FX_BASE_URL.test(baseUrl)) {
    throw new ProxyRefusalError(
      'bad-base-url',
      'fx accepts only http://127.0.0.1:<port> or http://[::1]:<port> as its gateway endpoint, not localhost. Pass the proxy root by address.'
    );
  }
  const settings = readSettings(current);
  const endpoint = settings?.gateway_endpoint;
  // mergeJson deep-merges, so any other member of an earlier object would stay: one that is not exactly this move's
  // goes whole first. fx rewrites the file itself, so everything else is merged, not replaced.
  const same =
    isObject(endpoint) &&
    Object.keys(endpoint).length === 2 &&
    endpoint.base_url === baseUrl &&
    endpoint.key_file === FX_PROXY_KEY_FILE;
  const cleaned = same
    ? current
    : (removeJsonPaths(current, [['gateway_endpoint']]) ?? current);
  return mergeJson(cleaned, {
    gateway_endpoint: { base_url: baseUrl, key_file: FX_PROXY_KEY_FILE },
  });
}

/**
 * fx's settings as they are now, with only the move's `gateway_endpoint` put back as `before` has it: taken out, or
 * the person's own earlier object back. fx writes this file itself in ordinary use (`/model`, `fx login`), and
 * everything it wrote stays, in the file's own formatting. See `ProxyFilesSupport.unmove`.
 */
function unmoveSettings(
  before: string | null,
  now: string,
  afterSha256: string | undefined
): string | null | undefined {
  const was = before === null ? {} : jsonObject(before);
  const is = jsonObject(now);
  if (!was || !is) return undefined;
  // The move's object, and one the move changed: the same object before means this write didn't set it.
  const endpoint = is.gateway_endpoint;
  if (!isMoveEndpoint(endpoint)) return undefined;
  if (sameValue(was.gateway_endpoint, endpoint)) return undefined;
  // This write's object, not a later move's: the move from `before` to this address writes exactly the file the
  // write left. A later move to another port, or a move from other settings, gives other bytes.
  if (afterSha256 !== undefined) {
    let written: string;
    try {
      written = moveSettings(before, endpoint.base_url);
    } catch {
      return undefined;
    }
    const sha = createHash('sha256').update(written).digest('hex');
    if (sha !== afterSha256) return undefined;
  }
  const removed = removeJsonPaths(now, [['gateway_endpoint']]) ?? now;
  let text = removed;
  if (Object.hasOwn(was, 'gateway_endpoint')) {
    const value = was.gateway_endpoint;
    // In place where a merge gives exactly the earlier value, else added again.
    const inPlace = mergeJson(now, { gateway_endpoint: value });
    text = sameValue(jsonObject(inPlace)?.gateway_endpoint, value)
      ? inPlace
      : mergeJson(removed, { gateway_endpoint: value });
  }
  if (before === null && !Object.keys(jsonObject(text) ?? {}).length) {
    return null;
  }
  return text;
}

const FX_VERSION_NOTE = `fx reads this setting from version ${FX_GATEWAY_ENDPOINT_MIN_VERSION}. An older fx keeps its current sign-in until it is updated with fx upgrade.`;

/** fx's settings, parsed; undefined for no file. Throws a refusal for one fx could not read. */
function readSettings(
  current: string | null
): Record<string, unknown> | undefined {
  if (!current?.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(current);
  } catch {
    parsed = undefined;
  }
  if (!isObject(parsed)) {
    throw new ProxyRefusalError(
      'unreadable',
      "fx's settings could not be read, so nothing would change. Fix the file, then preview again."
    );
  }
  return parsed;
}

// fx talks to the gateway natively, so setup only settles the credential: the key is
// exported as AI_GATEWAY_API_KEY and credential_source pins fx to it, over `fx login`.
export const fx: CodingAgent = {
  id: 'fx',
  displayName: 'fx',
  docsUrl: codingAgentDocsUrl('fx'),

  async detect(home) {
    return pathExists(join(home, '.fx'));
  },

  configPath(ctx) {
    return ctx.overrides?.['fx'] ?? join(ctx.home, '.fx', 'settings.json');
  },

  // While fx's settings hold a `gateway_endpoint` object at the root, every AI Gateway request goes to its `base_url`
  // (http://127.0.0.1:<port> or http://[::1]:<port>, no path) with the key in its `key_file`, an owner-only file in
  // fx's folder, ahead of any other credential. Without it fx behaves as before, so a move writes the object and
  // undoing it takes the object out. fx builds chat as `<base_url>/v4/ai/language-model`: the route is the root.
  // https://fx.sh/docs/getting-started/authentication.md
  proxy: {
    kind: 'files',
    unavailableReason() {
      if (process.platform === 'win32') {
        return 'fx proxy setup is not available on native Windows. Use AI Gateway with an API key instead.';
      }
      return undefined;
    },
    route: '',
    // Settings first: `endpoint` reads them from docs[0].
    files: home => [
      join(home, '.fx', 'settings.json'),
      join(home, '.fx', FX_PROXY_KEY_FILE),
    ],
    relocatedBy: [{ env: 'FX_HOME', dir: home => join(home, '.fx') }],
    plan({ home, baseUrl, token }) {
      // The key file first: a write that stops between the two leaves fx on its old credential with a spare file,
      // not on an endpoint whose key is missing.
      return [
        {
          path: join(home, '.fx', FX_PROXY_KEY_FILE),
          label: 'fx local token',
          format: 'text',
          mode: 0o600,
          transform: () => `${token}\n`,
        },
        {
          path: join(home, '.fx', 'settings.json'),
          label: 'fx settings',
          format: 'json',
          // No mode: the settings hold no token, so the file keeps its own.
          transform: current => moveSettings(current, baseUrl),
          notes: () => [FX_VERSION_NOTE],
        },
      ];
    },
    // fx writes its settings itself, so an undo puts back only the move's object. The key file has nothing of fx's
    // in it: the caller's own restore deletes it.
    unmove(path, before, now, afterSha256) {
      return basename(path) === 'settings.json'
        ? unmoveSettings(before, now, afterSha256)
        : undefined;
    },
    endpoint(docs) {
      const settings = docs[0];
      if (!isObject(settings)) return undefined;
      // fx uses the object whenever it is there and valid, whatever else the settings say.
      const endpoint = settings.gateway_endpoint;
      if (!isObject(endpoint)) return undefined;
      const { base_url: url, key_file: keyFile } = endpoint;
      return typeof url === 'string' &&
        FX_BASE_URL.test(url) &&
        typeof keyFile === 'string' &&
        FX_KEY_FILE.test(keyFile)
        ? url
        : undefined;
    },
  },

  buildPlan(ctx) {
    const path = this.configPath(ctx);
    return {
      fileChanges: [
        {
          path,
          label: 'fx settings',
          format: 'json',
          transform: current => {
            const merged = mergeJson(current, {
              credential_source: 'ai_gateway_api_key',
            });
            // A move's `gateway_endpoint` outranks every credential_source, so key mode would not take effect beside
            // it: the object goes when it names the move's key file. One naming another file is someone else's.
            const endpoint = (JSON.parse(merged) as Record<string, unknown>)
              .gateway_endpoint;
            const moved =
              isObject(endpoint) && endpoint.key_file === FX_PROXY_KEY_FILE;
            return moved
              ? (removeJsonPaths(merged, [['gateway_endpoint']]) ?? merged)
              : merged;
          },
        },
        // A move's key file, emptied after the settings stop naming it: a plan can't delete a file, and the token has
        // no use once the move's endpoint is gone. One that isn't there stays that way.
        {
          path: join(dirname(path), FX_PROXY_KEY_FILE),
          label: 'fx local token',
          format: 'text',
          mode: 0o600,
          transform: current => (current?.trim() ? '' : current),
        },
      ],
      envExports: [{ name: GATEWAY_API_KEY_ENV, value: ctx.apiKey }],
      notes: [
        `fx will authenticate with ${GATEWAY_API_KEY_ENV}; open a new terminal so it is loaded, then confirm with fx status.`,
        ...(ctx.tokenPass
          ? []
          : [
              'Pick a model with /model or browse the catalog with /models — the whole gateway catalog is available.',
            ]),
      ],
    };
  },
};
