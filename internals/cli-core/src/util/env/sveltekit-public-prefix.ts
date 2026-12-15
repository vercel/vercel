import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isErrnoException } from '@vercel/error-utils';

/**
 * The `kit.env.publicPrefix` of a SvelteKit config, read without running the
 * config. `prefix: null` means the config does not set one, so SvelteKit uses
 * its default.
 *
 * The result is `ready` only when each step from the default export to the
 * prefix is a plain literal. Everything else is `unavailable`: the caller must
 * not treat a name as private then.
 */
export type SvelteKitPublicPrefix =
  | { status: 'ready'; prefix: string | null }
  | { status: 'unavailable' };

export type LocalSvelteKitPublicPrefixes =
  | { status: 'missing' }
  | { status: 'unavailable' }
  | { status: 'ready'; prefixes: string[] };

interface Token {
  kind: 'word' | 'string' | 'punct' | 'other';
  text: string;
  /** True when a line break is between this token and the token before it. */
  newlineBefore: boolean;
  /** A string is plain when its text in the source is its value. */
  plain?: boolean;
}

interface Program {
  tokens: Token[];
  /** For a bracket, the index of the bracket that pairs with it. */
  partner: number[];
  /** The number of open brackets around a token. */
  depth: number[];
  /** The index of the open bracket that is directly around a token, or -1. */
  enclosing: number[];
  /** Words in the `${}` placeholders of templates. They are not tokens. */
  placeholderWords: Set<string>;
}

interface Property {
  key: string | undefined;
  /** The value is `tokens[start..end)`. It is empty for a method or shorthand. */
  start: number;
  end: number;
}

interface ObjectLiteral {
  properties: Property[];
  /** A spread or a computed key can set a property that is not in the list. */
  hasUnknownKeys: boolean;
}

type Lookup =
  | { found: 'absent' }
  | { found: 'unknown' }
  | { found: 'value'; start: number; end: number };

const UNAVAILABLE = { status: 'unavailable' } as const;

const PUNCTUATOR =
  /\.\.\.|=>|[=!]=*|[<>]{1,3}=?|&&=?|\|\|=?|\?\?=?|\*\*=?|\+\+|--|[-+*/%&|^]=?|[~?:.,;()[\]{}@#]/y;

// A `/` after one of these words starts a regular expression, not a division.
const WORDS_BEFORE_REGEX = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
]);

const CLOSING_BRACKET = new Map([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
]);

const MEMBER_MODIFIERS = new Set(['get', 'set', 'async', 'static']);
const DECLARATION_KEYWORDS = new Set(['const', 'let', 'var']);
// A word that continues the expression before it.
const OPERATOR_WORDS = new Set(['in', 'instanceof']);

function isWordStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code > 127
  );
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

// LF, CR, LINE SEPARATOR, PARAGRAPH SEPARATOR
function isLineTerminator(code: number): boolean {
  return code === 10 || code === 13 || code === 0x2028 || code === 0x2029;
}

function is(
  token: Token | undefined,
  kind: Token['kind'],
  text?: string
): boolean {
  return (
    token !== undefined &&
    token.kind === kind &&
    (text === undefined || token.text === text)
  );
}

/**
 * Tells if a `/` after `tokens` starts a regular expression or is a division.
 * When the two are possible, a wrong answer hides code from the reader, so
 * the answer is `unknown`.
 */
function slashMeaning(tokens: Token[]): 'regex' | 'division' | 'unknown' {
  const previous = tokens[tokens.length - 1];
  if (!previous) return 'regex';
  if (previous.kind === 'punct') {
    if (previous.text === ')' || previous.text === '}') return 'unknown';
    return [']', '++', '--'].includes(previous.text) ? 'division' : 'regex';
  }
  if (previous.kind !== 'word') return 'division';
  // A member name is not a keyword: `iterator.return / 2` is a division.
  if (is(tokens[tokens.length - 2], 'punct', '.')) return 'division';
  // `of` is a keyword in `for (x of /re/)` and can also be a variable name.
  if (previous.text === 'of') return 'unknown';
  return WORDS_BEFORE_REGEX.has(previous.text) ? 'regex' : 'division';
}

/** Splits the source into tokens. Comments are dropped. */
function tokenize(
  source: string
): { tokens: Token[]; placeholderWords: Set<string> } | null {
  const length = source.length;
  const placeholderWords = new Set<string>();
  let i = 0;

  const skipLine = () => {
    while (i < length && !isLineTerminator(source.charCodeAt(i))) i++;
  };
  // A hashbang line is a comment.
  if (source.startsWith('#!')) skipLine();

  // Reads to the end of the source, or to the `}` that closes a `${`.
  function lex(inPlaceholder: boolean): Token[] | null {
    const tokens: Token[] = [];
    let openBraces = 0;
    let newlineBefore = false;
    const push = (token: Omit<Token, 'newlineBefore'>) => {
      tokens.push({ ...token, newlineBefore });
      newlineBefore = false;
    };
    while (i < length) {
      const char = source[i];
      const next = source[i + 1];
      if (isLineTerminator(source.charCodeAt(i))) {
        newlineBefore = true;
        i++;
        continue;
      }
      if (/\s/.test(char)) {
        i++;
        continue;
      }
      if (char === '/' && next === '/') {
        skipLine();
        continue;
      }
      if (char === '/' && next === '*') {
        const end = source.indexOf('*/', i + 2);
        if (end === -1) return null;
        for (let j = i; j < end; j++) {
          if (isLineTerminator(source.charCodeAt(j))) newlineBefore = true;
        }
        i = end + 2;
        continue;
      }
      if (char === "'" || char === '"') {
        let plain = true;
        let end = i + 1;
        while (end < length && source[end] !== char) {
          if (source[end] === '\n' || source[end] === '\r') return null;
          if (source[end] === '\\') {
            plain = false;
            end++;
          }
          end++;
        }
        if (end >= length) return null;
        push({ kind: 'string', text: source.slice(i + 1, end), plain });
        i = end + 1;
        continue;
      }
      if (char === '`') {
        const start = i + 1;
        let plain = true;
        let closed = false;
        i++;
        while (i < length) {
          if (source[i] === '\\') {
            plain = false;
            i += 2;
          } else if (source[i] === '`') {
            closed = true;
            break;
          } else if (source[i] === '$' && source[i + 1] === '{') {
            plain = false;
            i += 2;
            const inner = lex(true);
            if (inner === null) return null;
            for (const token of inner) {
              if (token.kind === 'word') placeholderWords.add(token.text);
            }
          } else {
            // JavaScript changes CR and CRLF in a template to LF.
            if (source[i] === '\r') plain = false;
            i++;
          }
        }
        if (!closed) return null;
        push({ kind: 'string', text: source.slice(start, i), plain });
        i++;
        continue;
      }
      if (char === '/') {
        const meaning = slashMeaning(tokens);
        if (meaning === 'unknown') return null;
        if (meaning === 'regex') {
          let end = i + 1;
          let inClass = false;
          for (; ; end++) {
            const c = source[end];
            if (c === undefined || isLineTerminator(c.charCodeAt(0))) {
              return null;
            }
            if (c === '\\') {
              end++;
            } else if (c === '[') {
              inClass = true;
            } else if (c === ']') {
              inClass = false;
            } else if (c === '/' && !inClass) {
              break;
            }
          }
          end++;
          while (end < length && isWordStart(source.charCodeAt(end))) end++;
          push({ kind: 'other', text: '' });
          i = end;
          continue;
        }
      }
      const code = source.charCodeAt(i);
      if (isWordStart(code) || isDigit(code)) {
        const kind = isDigit(code) ? 'other' : 'word';
        let end = i + 1;
        while (end < length) {
          const c = source.charCodeAt(end);
          if (!isWordStart(c) && !isDigit(c) && !(kind === 'other' && c === 46))
            break;
          end++;
        }
        push({ kind, text: source.slice(i, end) });
        i = end;
        continue;
      }
      PUNCTUATOR.lastIndex = i;
      const text = PUNCTUATOR.exec(source)?.[0];
      if (text === undefined) return null;
      i += text.length;
      if (inPlaceholder && text === '{') {
        openBraces++;
      } else if (inPlaceholder && text === '}') {
        if (openBraces === 0) return tokens;
        openBraces--;
      }
      push({ kind: 'punct', text });
    }
    return inPlaceholder ? null : tokens;
  }

  const tokens = lex(false);
  return tokens && { tokens, placeholderWords };
}

function matchBrackets(
  tokens: Token[]
): Pick<Program, 'partner' | 'depth' | 'enclosing'> | null {
  const partner = new Array<number>(tokens.length).fill(-1);
  const depth = new Array<number>(tokens.length).fill(0);
  const enclosing = new Array<number>(tokens.length).fill(-1);
  const open: number[] = [];
  tokens.forEach((token, index) => {
    depth[index] = open.length;
    enclosing[index] = open[open.length - 1] ?? -1;
    if (token.kind !== 'punct') return;
    if (CLOSING_BRACKET.has(token.text)) {
      open.push(index);
      return;
    }
    if (token.text !== ')' && token.text !== ']' && token.text !== '}') return;
    const start = open[open.length - 1];
    if (
      start === undefined ||
      CLOSING_BRACKET.get(tokens[start].text) !== token.text
    ) {
      // Keep the bracket open, so that the final check fails.
      open.push(index);
      return;
    }
    open.pop();
    partner[start] = index;
    partner[index] = start;
    depth[index] = open.length;
    enclosing[index] = open[open.length - 1] ?? -1;
  });
  return open.length === 0 ? { partner, depth, enclosing } : null;
}

/** Returns the index of the next `,` at this level, or `end`. */
function skipValue(program: Program, from: number, end: number): number {
  let i = from;
  while (i < end && !is(program.tokens[i], 'punct', ',')) {
    const close = program.partner[i];
    i = close > i ? close + 1 : i + 1;
  }
  return i;
}

function isKeyStart(token: Token | undefined): boolean {
  return (
    token !== undefined &&
    (token.kind !== 'punct' || token.text === '[' || token.text === '*')
  );
}

/** Lists the members of the object literal that opens at `open`. */
function readObject(program: Program, open: number): ObjectLiteral | null {
  const { tokens, partner } = program;
  const end = partner[open];
  const properties: Property[] = [];
  let hasUnknownKeys = false;
  let i = open + 1;
  while (i < end) {
    if (is(tokens[i], 'punct', ',')) {
      i++;
      continue;
    }
    // `get key() {}`, `async key() {}`, `*key() {}`: the key is the next token.
    let isMethod = false;
    while (
      (is(tokens[i], 'punct', '*') ||
        (tokens[i].kind === 'word' && MEMBER_MODIFIERS.has(tokens[i].text))) &&
      isKeyStart(tokens[i + 1])
    ) {
      isMethod = true;
      i++;
    }
    const token = tokens[i];
    if (is(token, 'punct', '...') || is(token, 'punct', '[')) {
      hasUnknownKeys = true;
      i = skipValue(program, i, end);
      continue;
    }
    if (token.kind === 'punct') return null;
    let key: string | undefined = token.text;
    if (token.kind === 'string' && !token.plain) {
      key = undefined;
      hasUnknownKeys = true;
    }
    // `__proto__: value` sets the prototype. Its keys are then inherited.
    if (key === '__proto__') hasUnknownKeys = true;
    const after = tokens[i + 1];
    if (is(after, 'punct', ':') && !isMethod) {
      const valueEnd = skipValue(program, i + 2, end);
      properties.push({ key, start: i + 2, end: valueEnd });
      i = valueEnd;
    } else if (is(after, 'punct', '(')) {
      properties.push({ key, start: i, end: i });
      i = skipValue(program, i + 1, end);
    } else if ((is(after, 'punct', ',') || i + 1 === end) && !isMethod) {
      properties.push({ key, start: i, end: i });
      i++;
    } else {
      return null;
    }
  }
  return { properties, hasUnknownKeys };
}

function lookUp(program: Program, open: number, key: string): Lookup {
  const object = readObject(program, open);
  if (!object || object.hasUnknownKeys) return { found: 'unknown' };
  const matches = object.properties.filter(property => property.key === key);
  if (matches.length === 0) return { found: 'absent' };
  const [{ start, end }] = matches;
  if (matches.length > 1 || start === end) return { found: 'unknown' };
  return { found: 'value', start, end };
}

/** True when `tokens[from..end)` is empty or a TypeScript `as T` / `satisfies T`. */
function isTypeOnly(program: Program, from: number, end: number): boolean {
  const { tokens } = program;
  if (from === end) return true;
  if (!is(tokens[from], 'word', 'as') && !is(tokens[from], 'word', 'satisfies'))
    return false;
  for (let i = from + 1; i < end; i++) {
    if (tokens[i].kind !== 'word' && !is(tokens[i], 'punct', '.')) return false;
  }
  return end > from + 1;
}

/**
 * Returns the index of the `{` when `tokens[start..end)` is an object literal.
 * Parentheses around it, and a TypeScript `as T` or `satisfies T` after it,
 * are permitted.
 */
function objectLiteralAt(
  program: Program,
  start: number,
  end: number
): number | null {
  const { tokens, partner } = program;
  const first = tokens[start];
  if (start >= end || !first || first.kind !== 'punct') return null;
  if (first.text !== '{' && first.text !== '(') return null;
  const close = partner[start];
  if (close >= end || !isTypeOnly(program, close + 1, end)) return null;
  return first.text === '{'
    ? start
    : objectLiteralAt(program, start + 1, close);
}

/** True when the expression that ends before `index` is a full statement. */
function endsExpression(program: Program, index: number): boolean {
  const { tokens } = program;
  let i = index;
  if (is(tokens[i], 'word', 'as') || is(tokens[i], 'word', 'satisfies')) {
    // A TypeScript type after the value, such as `satisfies Config`.
    i++;
    while (
      tokens[i] &&
      !tokens[i].newlineBefore &&
      (tokens[i].kind === 'word' || is(tokens[i], 'punct', '.'))
    ) {
      i++;
    }
  }
  const token = tokens[i];
  if (!token || is(token, 'punct', ';')) return true;
  // Without a semicolon, only a word on a new line starts a new statement.
  return (
    token.kind === 'word' &&
    token.newlineBefore &&
    !OPERATOR_WORDS.has(token.text)
  );
}

/**
 * False for a token that has the name of a variable but does not refer to
 * it: a member name (`dotenv.config`), an object key, or an import specifier.
 */
function isBindingUse(program: Program, index: number): boolean {
  const { tokens, enclosing } = program;
  const before = tokens[index - 1];
  if (is(before, 'punct', '.')) return false;
  if (
    is(tokens[index + 1], 'punct', ':') &&
    (is(before, 'punct', '{') || is(before, 'punct', ','))
  ) {
    return false;
  }
  const open = enclosing[index];
  if (open !== -1 && is(tokens[open], 'punct', '{')) {
    // `import { config as load } from 'x'`: go back on the line of the `{`.
    for (let i = open - 1; i >= 0; i--) {
      const token = tokens[i];
      if (is(token, 'word', 'import')) return false;
      const isImportClause =
        token.kind === 'word' ||
        is(token, 'punct', ',') ||
        is(token, 'punct', '*');
      if (!isImportClause || token.newlineBefore) break;
    }
  }
  return true;
}

/** Returns the index of the `{` of the object literal that is the default export. */
function findDefaultExport(program: Program): number | null {
  const { tokens, partner, depth } = program;
  const exports = tokens.flatMap((token, index) =>
    depth[index] === 0 &&
    is(token, 'word', 'export') &&
    is(tokens[index + 1], 'word', 'default')
      ? [index + 2]
      : []
  );
  if (exports.length !== 1) return null;
  const [value] = exports;

  if (is(tokens[value], 'punct', '{') || is(tokens[value], 'punct', '(')) {
    const end = partner[value] + 1;
    return endsExpression(program, end)
      ? objectLiteralAt(program, value, end)
      : null;
  }

  // `const config = { ... }; export default config;`
  const name = tokens[value];
  if (!is(name, 'word') || !endsExpression(program, value + 1)) return null;
  if (program.placeholderWords.has(name.text)) return null;
  const uses = tokens.flatMap((token, index) =>
    is(token, 'word', name.text) && isBindingUse(program, index) ? [index] : []
  );
  const declarations = uses.filter(
    index =>
      depth[index] === 0 &&
      is(tokens[index - 1], 'word') &&
      DECLARATION_KEYWORDS.has(tokens[index - 1].text)
  );
  if (declarations.length !== 1) return null;

  let i = declarations[0] + 1;
  if (is(tokens[i], 'punct', ':')) {
    // A TypeScript type annotation. Go to the initializer.
    while (
      i < tokens.length &&
      !is(tokens[i], 'punct', '=') &&
      !is(tokens[i], 'punct', ';')
    ) {
      i = partner[i] > i ? partner[i] + 1 : i + 1;
    }
  }
  const start = i + 1;
  if (
    !is(tokens[i], 'punct', '=') ||
    (!is(tokens[start], 'punct', '{') && !is(tokens[start], 'punct', '('))
  ) {
    return null;
  }
  const end = partner[start] + 1;
  if (!endsExpression(program, end)) return null;

  // Outside the object, only the declaration and the export can use the name.
  // A different use can change the object after its declaration.
  const outside = uses.filter(index => index < start || index >= end);
  return outside.length === 2 ? objectLiteralAt(program, start, end) : null;
}

/**
 * Reads `kit.env.publicPrefix` from the text of `svelte.config.js`.
 */
export function parseSvelteKitPublicEnvVarPrefix(
  config: string
): SvelteKitPublicPrefix {
  const lexed = tokenize(config);
  const brackets = lexed && matchBrackets(lexed.tokens);
  if (!lexed || !brackets) return UNAVAILABLE;
  const program: Program = { ...lexed, ...brackets };

  let object = findDefaultExport(program);
  if (object === null) return UNAVAILABLE;

  for (const key of ['kit', 'env']) {
    const lookup = lookUp(program, object, key);
    if (lookup.found === 'absent') return { status: 'ready', prefix: null };
    if (lookup.found === 'unknown') return UNAVAILABLE;
    object = objectLiteralAt(program, lookup.start, lookup.end);
    if (object === null) return UNAVAILABLE;
  }

  const lookup = lookUp(program, object, 'publicPrefix');
  if (lookup.found === 'absent') return { status: 'ready', prefix: null };
  if (lookup.found === 'unknown') return UNAVAILABLE;
  const value = program.tokens[lookup.start];
  if (
    !is(value, 'string') ||
    !value.plain ||
    !isTypeOnly(program, lookup.start + 1, lookup.end)
  ) {
    return UNAVAILABLE;
  }
  return { status: 'ready', prefix: value.text };
}

/**
 * Reads the public prefixes of the SvelteKit project in `cwd`.
 *
 * `missing` means there is no `svelte.config.js`. `unavailable` means there is
 * one, but its prefix cannot be read.
 */
export async function readLocalSvelteKitPublicPrefixes(
  cwd: string,
  rootDirectory?: string | null
): Promise<LocalSvelteKitPublicPrefixes> {
  const projectRoot = rootDirectory ? join(cwd, rootDirectory) : cwd;
  let config: string;
  try {
    config = await readFile(join(projectRoot, 'svelte.config.js'), 'utf8');
  } catch (error) {
    // A file that exists but cannot be read can still set a prefix.
    return isErrnoException(error) &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      ? { status: 'missing' }
      : { status: 'unavailable' };
  }
  const parsed = parseSvelteKitPublicEnvVarPrefix(config);
  if (parsed.status === 'unavailable') return { status: 'unavailable' };
  return { status: 'ready', prefixes: [parsed.prefix ?? 'PUBLIC_', 'VITE_'] };
}
