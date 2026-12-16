/** For what setup stores or a person shares, unlike `maskDiffText`, which keeps more so a preview stays readable. */

const MASK = '••••';

const STRONG_WORDS = new Set([
  'password',
  'passwords',
  'passwd',
  'passphrase',
  'secret',
  'secrets',
  'token',
  'credential',
  'credentials',
]);

const LAST_WORDS = new Set([
  'pwd',
  'pass',
  'auth',
  'authorization',
  'cookie',
  'apikey',
]);

const KEY_QUALIFIERS = new Set([
  'api',
  'access',
  'private',
  'secret',
  'client',
  'signing',
  'encryption',
  'master',
  'ssh',
  'gateway',
  'session',
  'auth',
]);

/** Strong words count anywhere, weaker ones and a qualified `key` (`apiKey`, `GEMINI_KEY`) only last: not `maxTokens`. */
function isSecretName(name: string): boolean {
  if (name === 'PWD') return false;
  const words = name
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z\d]+/)
    .filter(word => word !== '' && !/^\d+$/.test(word));
  if (words.some(word => STRONG_WORDS.has(word))) return true;
  const last = words[words.length - 1] ?? '';
  return last === 'key'
    ? words.length === 1 ||
        KEY_QUALIFIERS.has(words[words.length - 2]) ||
        !/[a-z]/.test(name) ||
        /^x-/i.test(name)
    : LAST_WORDS.has(last);
}

function maskValue(value: string): string {
  return value.length >= 20 ? `${MASK}${value.slice(-4)}` : MASK;
}

function isReferenceOrMasked(value: string): boolean {
  return (
    value === '' ||
    /^\$(?:[({]|[A-Z_][A-Z\d_]*$)/.test(value) ||
    (value.startsWith(MASK) && value.length <= MASK.length + 4) ||
    /^(?:true|false|null)$/.test(value)
  );
}

function maskLiteral(value: string): string {
  return isReferenceOrMasked(value) ? value : maskValue(value);
}

function maskNamed(name: string, value: string): string | undefined {
  return isSecretName(name) && !isReferenceOrMasked(value)
    ? maskValue(value)
    : undefined;
}

function maskQuoted(name: string, raw: string): string {
  const quoted = /^(["']).*\1$/s.test(raw);
  const inner = quoted ? raw.slice(1, -1) : raw;
  const masked = maskNamed(name, inner);
  if (masked === undefined) return raw;
  return quoted ? `${raw[0]}${masked}${raw[0]}` : masked;
}

const QUOTED = String.raw`"(?:[^"\\\n]|\\.)*"|'[^'\n]*'`;

type Rule = [RegExp, (...groups: string[]) => string];

const RULES: Record<string, Rule> = {
  quotedField: [
    new RegExp(String.raw`(["'])([^"'\n]*)\1(\s*:\s*)(${QUOTED})`, 'g'),
    (_m, q, name, sep, value) =>
      `${q}${name}${q}${sep}${maskQuoted(name, value)}`,
  ],
  assignment: [
    new RegExp(
      String.raw`(^|[^\w$.-])([A-Za-z_][\w.-]*)(\s*=\s*|\s*:\s*(?=["']))(${QUOTED}|[^\s"',;&|)}\]]+)`,
      'gm'
    ),
    (_m, lead, name, sep, value) =>
      `${lead}${name}${sep}${maskQuoted(name, value)}`,
  ],
  fishSet: [
    new RegExp(
      String.raw`(\bset\s+(?:-\w+\s+)*)([A-Za-z_]\w*)(\s+)(${QUOTED}|\S+)`,
      'g'
    ),
    (match, lead, name, sep, value) =>
      value.startsWith('(')
        ? match
        : `${lead}${name}${sep}${maskQuoted(name, value)}`,
  ],
  flag: [
    new RegExp(String.raw`(--[\w-]+)(=|\s+)(${QUOTED}|[^\s"'-][^\s"']*)`, 'g'),
    (_m, flag, sep, value) => `${flag}${sep}${maskQuoted(flag, value)}`,
  ],
  yamlLine: [
    /^(\s*(?:-\s+)?)([\w.-]+)(\s*:[ \t]+)([^\s#"'{[\]|>&*!](?:\S|[^\S\n]+(?=[^\s#]))*)([^\S\n]*(?:#.*)?)$/gm,
    (_m, lead, name, sep, value, tail) =>
      `${lead}${name}${sep}${maskNamed(name, value) ?? value}${tail}`,
  ],
  authHeader: [
    /\b((?:proxy-)?authorization|x-[\w-]+)(\s*:\s*)((?:bearer|basic|token|digest)\s+)?([^\s"',;]+)/gi,
    (match, name, sep, scheme = '', value) =>
      isSecretName(name)
        ? `${name}${sep}${scheme}${maskLiteral(value)}`
        : match,
  ],
  cookieHeader: [
    /\b((?:set-)?cookie)(\s*:\s*)([^\n"]+)/gi,
    (_m, name, sep, value) => `${name}${sep}${maskLiteral(value.trim())}`,
  ],
  bearer: [
    /\b(bearer\s+)([\w.~+/=-]{8,})/gi,
    (_m, lead, value) => `${lead}${maskValue(value)}`,
  ],
  urlPassword: [
    /\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@]*):([^\s/@]+)@/gi,
    (_m, scheme, user, password) =>
      `${scheme}${user}:${maskLiteral(password)}@`,
  ],
  prefixedKeyOrJwt: [
    /\b(?:sk-[A-Za-z0-9_-]{16,}|[sr]k_live_[A-Za-z0-9]{16,}|AIza[\w-]{30,}|gsk_[A-Za-z0-9]{20,}|xai-[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{20,}|glpat-[\w-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abps]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|ya29\.[\w-]{20,}|vck_[A-Za-z0-9_-]{8,}|vgl_[A-Za-z0-9_-]{8,}|eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*)/g,
    match => maskValue(match),
  ],
};

export function scrubSecretText(
  text: string,
  secrets: readonly string[] = []
): string {
  let out = text;
  for (const secret of [...secrets]
    .filter(s => s.length >= 4)
    .sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join(maskValue(secret));
  }
  for (const [pattern, replace] of Object.values(RULES)) {
    out = out.replace(pattern, replace as (...args: string[]) => string);
  }
  return out;
}

function errorFields(error: Error): Record<string, unknown> {
  const { code, cause } = error as Error & { code?: unknown; cause?: unknown };
  return Object.fromEntries(
    Object.entries({
      name: error.name,
      message: error.message,
      code,
      cause,
    }).filter(([, field]) => field !== undefined)
  );
}

/**
 * Scrub before serializing: JSON escaping hides quoted values from the patterns. Everything under a credential name, or
 * the `value` of a `{ name, value }` pair naming one, masks whole. An error becomes `{ name, message, code, cause }`.
 */
export function scrubSecretValues<T>(
  value: T,
  secrets: readonly string[] = []
): T {
  const ancestors = new WeakSet<object>();
  const visit = (item: unknown, secret: boolean): unknown => {
    if (typeof item === 'string') {
      return secret && !isReferenceOrMasked(item)
        ? maskValue(item)
        : scrubSecretText(item, secrets);
    }
    if (item === null || typeof item !== 'object' || item instanceof Date) {
      return item;
    }
    if (ancestors.has(item)) return '[circular]';
    ancestors.add(item);
    try {
      if (Array.isArray(item)) return item.map(entry => visit(entry, secret));
      const source =
        item instanceof Error
          ? errorFields(item)
          : (item as Record<string, unknown>);
      const labelField = Object.prototype.hasOwnProperty.call(source, 'value')
        ? ['name', 'key'].find(field => typeof source[field] === 'string')
        : undefined;
      const label = labelField && (source[labelField] as string);
      return Object.fromEntries(
        Object.entries(source).map(([field, entry]) => [
          scrubSecretText(field, secrets),
          visit(
            entry,
            secret ||
              (field !== labelField &&
                isSecretName(field === 'value' && label ? label : field))
          ),
        ])
      );
    } finally {
      ancestors.delete(item);
    }
  };
  return visit(value, false) as T;
}
