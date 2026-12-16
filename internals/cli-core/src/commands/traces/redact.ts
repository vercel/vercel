import stripAnsi from 'strip-ansi';
import { remoteText } from '../../util/output/remote-text';
import type { Span } from './types';

const REDACTED = '<redacted>';

// Attribute keys promoted into row-level hints, in priority order. Tree rows
// show only the first match; error entries show every match. Spans use both
// the older OpenTelemetry names and their current replacements, so each pair
// is listed together. Values are redacted by `readAttrHints` before display.
export const ATTR_HINT_KEYS = [
  'http.url',
  'url.full',
  'http.target',
  'url.path',
  'db.statement',
  'db.query.text',
  'http.status_code',
  'http.response.status_code',
] as const;

export type HintKey = (typeof ATTR_HINT_KEYS)[number];

const NON_SQL_SYSTEMS = new Set([
  'redis',
  'valkey',
  'memcached',
  'mongodb',
  'dynamodb',
  'elasticsearch',
  'opensearch',
]);

// Dialects where `"..."` quotes identifiers (e.g. Prisma/Postgres `"public"."User"`)
// rather than string literals. For MySQL/MariaDB, SQLite (which permits
// double-quoted string literals under DQS compatibility), or an unknown
// dialect, `"..."` is redacted so string literals cannot leak.
const DOUBLE_QUOTE_IDENTIFIER_SYSTEMS = new Set([
  'postgresql',
  'postgres',
  'oracle',
  'mssql',
  'sqlserver',
  'db2',
  'snowflake',
  'cockroachdb',
  'duckdb',
  'clickhouse',
]);

const BACKSLASH_ESCAPE_SYSTEMS = new Set(['mysql', 'mariadb']);

const VERB_RE = /^[A-Za-z][A-Za-z_.-]*$/;

// Single-pass SQL scanners (one for standard SQL where `\` is literal in plain
// `'...'` strings, one for MySQL/MariaDB where `\` escapes and `#` starts a
// line comment). Unclosed comments and strings match to end-of-input so
// truncated traces still redact trailing literals.
const SQL_COMMON_HEAD =
  "\\/\\*[\\s\\S]*?(?:\\*\\/|$)|--[^\\r\\n]*|(\\$(?:[A-Za-z_][A-Za-z0-9_]*)?\\$)[\\s\\S]*?(?:\\1|$)|\\b[Ee]'(?:''|\\\\[\\s\\S]|[^'\\\\])*(?:'|$)";
const SQL_COMMON_TAIL =
  '(?<![\\w$])0[xX][0-9a-fA-F]+\\b|(?<![\\w$.])(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[eE][+-]?\\d+)?(?![\\w$])';

const SQL_TOKEN_STANDARD = new RegExp(
  `${SQL_COMMON_HEAD}|"(?:""|[^"])*(?:"|$)|(?:\\b(?:[NnXxBb]|[Uu]&))?'(?:''|[^'])*(?:'|$)|${SQL_COMMON_TAIL}`,
  'g'
);

const SQL_TOKEN_BACKSLASH = new RegExp(
  `${SQL_COMMON_HEAD}|#[^\\r\\n]*|"(?:""|\\\\[\\s\\S]|[^"\\\\])*(?:"|$)|(?:\\b(?:[NnXxBb]|[Uu]&))?'(?:''|\\\\[\\s\\S]|[^'\\\\])*(?:'|$)|${SQL_COMMON_TAIL}`,
  'g'
);

// Single-pass JSON value redactor for MongoDB / DynamoDB / Elasticsearch or
// JSON payloads with no `db.system`. Keeps object keys (`"key":`) and replaces
// string and number values (including truncated trailing strings) with `?`.
const JSON_TOKEN =
  /("(?:\\[\s\S]|[^"\\])*")(?=\s*:)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|(?<![\w$])-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?(?![\w$])/g;

// Linear-time URL matchers: disjoint alternatives, no nested quantifiers, and
// a bounded IPv6 literal (`{1,45}` chars) so unclosed `[` or repeated prefixes
// cannot trigger quadratic backtracking. Once `?` or `#` starts, consume
// through the whitespace-delimited token; outer quotes or punctuation are
// peeled off the end by `splitTrailingDelimiters`.
const URL_BODY =
  '(?:[^\\s"<>[\\]/?#]*@)?(?:\\[[0-9a-fA-F:.%]{1,45}\\][^\\s"\'<>)[\\]?#]*|[^\\s"\'<>)[\\]?#]+)(?:[?#][^\\s]*)?';

const FULL_URL_IN_TEXT = new RegExp(
  `(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\\/\\/${URL_BODY}`,
  'giu'
);
const PROTOCOL_RELATIVE_IN_TEXT = new RegExp(
  `(^|[\\s[("'=\\p{Cc}\\p{Cf}])(\\/\\/${URL_BODY})`,
  'gu'
);

const NON_SEPARATOR_TOKEN = /[^\s\p{Cc}\p{Cf}]+/gu;
const RELATIVE_LEAD_CHARS = new Set(['(', '[', '"', "'", '=', ',']);

function redactRelativeTargetsInText(input: string): string {
  return input.replace(NON_SEPARATOR_TOKEN, token => {
    const lastCut = Math.max(token.lastIndexOf('?'), token.lastIndexOf('#'));
    if (lastCut === -1) {
      return token;
    }
    for (let i = 0; i < lastCut; i++) {
      if (
        token[i] === '/' &&
        token[i + 1] !== '/' &&
        (i === 0 || RELATIVE_LEAD_CHARS.has(token[i - 1]))
      ) {
        const prefix = token.slice(0, i);
        const [core, tail] = splitTrailingDelimiters(token.slice(i));
        return `${prefix}${redactPath(core)}${tail}`;
      }
    }
    return token;
  });
}

const TRAILING_DELIMITERS = new Set([
  '.',
  ',',
  ';',
  ':',
  '!',
  ')',
  ']',
  '"',
  "'",
  '>',
]);

function splitTrailingDelimiters(token: string): [core: string, tail: string] {
  let end = token.length;
  while (end > 0 && TRAILING_DELIMITERS.has(token[end - 1])) {
    if (
      token[end - 1] === '>' &&
      token.slice(0, end).endsWith(`?${REDACTED}`)
    ) {
      break;
    }
    end--;
  }
  return [token.slice(0, end), token.slice(end)];
}

export function readAttrString(
  attributes: Record<string, unknown> | undefined,
  key: string
): string | undefined {
  const value = attributes?.[key];
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    return String(value);
  }
  return undefined;
}

/**
 * Redacts userinfo, query parameters, and fragments from a URL so tokens,
 * credentials, and PII do not appear in default trace summaries.
 */
export function redactUrl(value: string): string {
  const clean = remoteText(value);
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'data:') {
      return `data:${REDACTED}`;
    }
    const query = parsed.search.length > 0 ? `?${REDACTED}` : '';
    const hasAuthority = clean.toLowerCase().startsWith(`${parsed.protocol}//`);
    if (hasAuthority) {
      const afterScheme = clean.slice(parsed.protocol.length + 2);
      const beforeQueryOrHash = afterScheme.split(/[?#]/, 1)[0];
      const pathname =
        parsed.pathname === '/' && !beforeQueryOrHash.includes('/')
          ? ''
          : parsed.pathname;
      return `${parsed.protocol}//${parsed.host}${pathname}${query}`;
    }
    return `${parsed.protocol}${parsed.pathname}${query}`;
  } catch {
    // Greedy up to the last `@` before `/?#` so passwords containing `@` do
    // not leak past the first `@`.
    const withoutUserinfo = clean.replace(
      /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]*@/gi,
      '$1'
    );
    const hashIndex = withoutUserinfo.indexOf('#');
    const withoutHash =
      hashIndex === -1 ? withoutUserinfo : withoutUserinfo.slice(0, hashIndex);
    const queryIndex = withoutHash.indexOf('?');
    if (queryIndex === -1) {
      return withoutHash;
    }
    const base = withoutHash.slice(0, queryIndex);
    return queryIndex + 1 < withoutHash.length ? `${base}?${REDACTED}` : base;
  }
}

/**
 * Redacts userinfo (on protocol-relative URLs), query parameters, and
 * fragments from an HTTP target/path (or full URL if recorded with a scheme).
 */
export function redactPath(value: string): string {
  const clean = remoteText(value);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(clean)) {
    return redactUrl(clean);
  }
  const withoutUserinfo = clean.startsWith('//')
    ? clean.replace(/^(\/\/)[^/?#\s]*@/, '$1')
    : clean;
  const hashIndex = withoutUserinfo.indexOf('#');
  const withoutHash =
    hashIndex === -1 ? withoutUserinfo : withoutUserinfo.slice(0, hashIndex);
  const queryIndex = withoutHash.indexOf('?');
  if (queryIndex === -1) {
    return withoutHash;
  }
  const base = withoutHash.slice(0, queryIndex);
  return queryIndex + 1 < withoutHash.length ? `${base}?${REDACTED}` : base;
}

/**
 * Redacts full URLs, protocol-relative URLs, and relative path query strings or
 * fragments embedded inside free text such as span names (`fetch GET https://…`)
 * or error status messages. Scans before `remoteText` converts newlines or
 * drops control/format separators, then cleans the result with `remoteText`.
 */
export function redactUrlsInText(value: string): string {
  const withoutAnsi = stripAnsi(value);
  const withoutFullUrls = withoutAnsi.replace(FULL_URL_IN_TEXT, match => {
    const [core, tail] = splitTrailingDelimiters(match);
    return `${redactUrl(core)}${tail}`;
  });
  const withoutProtoRelative = withoutFullUrls.replace(
    PROTOCOL_RELATIVE_IN_TEXT,
    (_match, lead: string, token: string) => {
      const [core, tail] = splitTrailingDelimiters(token);
      return `${lead}${redactPath(core)}${tail}`;
    }
  );
  const withoutRelativeTargets =
    redactRelativeTargetsInText(withoutProtoRelative);
  return remoteText(withoutRelativeTargets);
}

function redactJsonValues(value: string): string {
  const redacted = value.replace(
    JSON_TOKEN,
    (_match, keyGroup: string | undefined) => (keyGroup ? keyGroup : '?')
  );
  return remoteText(redacted.replace(/\s+/g, ' ').trim());
}

/**
 * Redacts SQL comments and literal values (strings, dollar-quoted strings,
 * hex, numbers) while preserving structure and `$1` placeholders. Double-quoted
 * identifiers are kept only for SQL dialects known to use them as identifiers;
 * for MySQL/MariaDB and unknown dialects they are redacted. For JSON queries
 * and non-SQL stores (Redis, MongoDB, etc.), values or arguments are redacted.
 */
export function redactSql(value: string, dbSystem?: string): string {
  const system = dbSystem?.trim().toLowerCase();
  const withoutAnsi = stripAnsi(value);
  const trimmedStart = withoutAnsi.trimStart();

  if (trimmedStart.startsWith('{') || trimmedStart.startsWith('[')) {
    return redactJsonValues(withoutAnsi);
  }

  if (system && NON_SQL_SYSTEMS.has(system)) {
    const clean = remoteText(withoutAnsi).trim();
    if (!clean) {
      return '';
    }
    const space = clean.search(/\s/);
    const verb = space === -1 ? clean : clean.slice(0, space);
    if (!VERB_RE.test(verb)) {
      return REDACTED;
    }
    return space === -1 ? verb : `${verb} ${REDACTED}`;
  }

  const keepDoubleQuotes = Boolean(
    system && DOUBLE_QUOTE_IDENTIFIER_SYSTEMS.has(system)
  );
  const tokenPattern =
    system && BACKSLASH_ESCAPE_SYSTEMS.has(system)
      ? SQL_TOKEN_BACKSLASH
      : SQL_TOKEN_STANDARD;

  // Preserve real newlines while scanning `--` / `#` comments so a single-line
  // comment stops at the end of its line.
  const redacted = withoutAnsi.replace(tokenPattern, match => {
    if (match.startsWith('/*')) {
      return ' ';
    }
    if (match.startsWith('--') || match.startsWith('#')) {
      return '';
    }
    if (match.startsWith('"')) {
      const closed = match.length >= 2 && match.endsWith('"');
      return keepDoubleQuotes && closed ? match : '?';
    }
    return '?';
  });
  return remoteText(redacted.replace(/\s+/g, ' ').trim());
}

const HINT_REDACTORS: Record<
  HintKey,
  (value: string, dbSystem?: string) => string
> = {
  'http.url': value => redactUrl(value),
  'url.full': value => redactUrl(value),
  'http.target': value => redactPath(value),
  'url.path': value => redactPath(value),
  'db.statement': (value, dbSystem) => redactSql(value, dbSystem),
  'db.query.text': (value, dbSystem) => redactSql(value, dbSystem),
  'http.status_code': value => remoteText(value),
  'http.response.status_code': value => remoteText(value),
};

/**
 * Reads the promoted diagnostic attributes from a span in priority order,
 * redacted and cleaned of terminal/control characters at full length. Callers
 * truncate after redaction so a cut-off value never exposes a secret.
 */
export function readAttrHints(
  attributes: Span['attributes']
): Array<{ key: HintKey; value: string }> {
  if (!attributes) {
    return [];
  }
  const dbSystem =
    readAttrString(attributes, 'db.system') ??
    readAttrString(attributes, 'db.system.name');
  const out: Array<{ key: HintKey; value: string }> = [];
  for (const key of ATTR_HINT_KEYS) {
    const raw = readAttrString(attributes, key);
    if (raw !== undefined) {
      const value = HINT_REDACTORS[key](raw, dbSystem);
      if (value !== '') {
        out.push({ key, value });
      }
    }
  }
  return out;
}
