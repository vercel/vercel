import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import {
  readFile,
  mkdir,
  mkdtemp,
  rm,
  access,
  open,
  lstat,
  realpath,
  rename,
  stat,
  link,
  unlink,
} from 'node:fs/promises';
import {
  keepAccessList,
  ownerOnlyOnWindows,
  privateDirectory,
} from './access-list';
import { sameValue } from './equal';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { parse as tomlParse, stringify as tomlStringify } from 'smol-toml';
import {
  applyEdits,
  modify,
  parse as jsoncParse,
  printParseErrorCode,
  type FormattingOptions as JsonFormattingOptions,
  type ParseError,
} from 'jsonc-parser';

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Follows symlinks: a directory (some agents' configPath) is not readable as a file. */
export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** True when `path` is a symlink. Only non-credential config writes follow it. */
export async function isSymlink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch {
    return false;
  }
}

export async function readFileOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

export type JsonObject = Record<string, unknown>;

/**
 * Why a file couldn't be parsed, with where but without what: parsers quote the file around the problem, which can
 * be a credential, and plans are shown and logged.
 */
export function parseErrorMessage(
  format: 'JSON' | 'TOML' | 'YAML',
  err: unknown
): string {
  const e = (err ?? {}) as {
    line?: unknown;
    column?: unknown;
    mark?: { line?: unknown; column?: unknown };
    message?: unknown;
  };
  const json = /\(line (\d+) column (\d+)\)/.exec(String(e.message ?? ''));
  const at =
    typeof e.line === 'number' && typeof e.column === 'number'
      ? [e.line, e.column]
      : typeof e.mark?.line === 'number' && typeof e.mark.column === 'number'
        ? [e.mark.line + 1, e.mark.column + 1]
        : json
          ? [json[1], json[2]]
          : null;
  return `existing file is not valid ${format}${at ? ` at line ${at[0]}, column ${at[1]}` : ''}`;
}

function isPlainObject(value: unknown): value is JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false;
  // TOML parsers hand back null-prototype tables.
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function deepMerge(base: JsonObject, patch: JsonObject): JsonObject {
  const out: JsonObject = { ...base };
  for (const [key, patchValue] of Object.entries(patch)) {
    const baseValue = out[key];
    if (isPlainObject(baseValue) && isPlainObject(patchValue)) {
      out[key] = deepMerge(baseValue, patchValue);
    } else {
      out[key] = patchValue;
    }
  }
  return out;
}

/** Match the file's own indentation and line endings when inserting keys. */
function detectJsonFormatting(text: string): JsonFormattingOptions {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const indent = text.match(/^([ \t]+)\S/m)?.[1];
  if (indent?.startsWith('\t')) {
    return { eol, insertSpaces: false, tabSize: 1 };
  }
  return { eol, insertSpaces: true, tabSize: indent?.length || 2 };
}

export function parseJsonObjectOrNull(
  current: string | null,
  parse: (text: string) => unknown = JSON.parse
): JsonObject | null {
  if (!current || !current.trim()) {
    return null;
  }
  let raw: unknown;
  try {
    raw = parse(current);
  } catch (err) {
    throw new Error(parseErrorMessage('JSON', err));
  }
  if (!isPlainObject(raw)) {
    throw new Error('existing file is not a JSON object');
  }
  return raw;
}

/**
 * The user's file is edited in place, never re-serialized: only the keys the
 * patch sets are spliced in (deep-merge semantics), so untouched content keeps
 * its exact formatting, and a patch that changes nothing returns the input
 * byte-for-byte. The edited text is re-parsed and compared against the full
 * merged document; any divergence (e.g. duplicate keys, where the text editor
 * and JSON.parse disagree about which occurrence wins) falls back to the
 * plain merge-and-rewrite.
 */
export function mergeJson(
  current: string | null,
  patch: JsonObject,
  parse: (text: string) => unknown = JSON.parse
): string {
  const raw = parseJsonObjectOrNull(current, parse);
  if (!current || raw === null) {
    return `${JSON.stringify(deepMerge({}, patch), null, 2)}\n`;
  }
  const merged = deepMerge(raw, patch);
  // Single-line (minified) files take the raw un-formatted edit so they stay
  // single-line; jsonc-parser's formatter would otherwise pretty-print the
  // whole line, i.e. the whole file.
  const modifyOptions = current.trim().includes('\n')
    ? { formattingOptions: detectJsonFormatting(current) }
    : {};
  try {
    let text = current;
    const splice = (
      existing: JsonObject | undefined,
      subPatch: JsonObject,
      path: string[]
    ) => {
      for (const [key, patchValue] of Object.entries(subPatch)) {
        const existingValue = existing?.[key];
        if (isPlainObject(patchValue) && isPlainObject(existingValue)) {
          splice(existingValue, patchValue, [...path, key]);
        } else if (!sameValue(existingValue, patchValue)) {
          text = applyEdits(
            text,
            modify(text, [...path, key], patchValue, modifyOptions)
          );
        }
      }
    };
    splice(raw, patch, []);
    if (sameValue(parse(text), merged)) {
      return text;
    }
  } catch {
    // fall through to the legacy rewrite
  }
  return `${JSON.stringify(merged, null, 2)}\n`;
}

/** JSON.parse for JSONC: comments and trailing commas allowed. */
export function parseJsonc(text: string): unknown {
  const errors: ParseError[] = [];
  const value = jsoncParse(text, errors, { allowTrailingComma: true });
  const first = errors[0];
  if (first) {
    throw new Error(
      `${printParseErrorCode(first.error)} at offset ${first.offset}`
    );
  }
  return value;
}

/** JSONC-aware mergeJson: in-place edits keep comments; the rare fallback rewrite drops them. */
export function mergeJsonc(current: string | null, patch: JsonObject): string {
  return mergeJson(current, patch, parseJsonc);
}

/**
 * Removes keys at the given paths (e.g. `['mcpServers', 'kit']`), editing the
 * text in place so the rest keeps its formatting and comments. Paths that
 * aren't there are ignored; a file with none of them comes back unchanged.
 */
export function removeJsonPaths(
  current: string | null,
  paths: string[][],
  parse: (text: string) => unknown = JSON.parse
): string | null {
  const raw = parseJsonObjectOrNull(current, parse);
  if (!current || raw === null) {
    return current;
  }
  const present = (doc: unknown, path: string[]) => {
    let node: unknown = doc;
    for (const key of path) {
      if (!isPlainObject(node) || !(key in node)) return false;
      node = node[key];
    }
    return true;
  };
  // Single-line files stay single-line, as in mergeJson.
  const modifyOptions = current.trim().includes('\n')
    ? { formattingOptions: detectJsonFormatting(current) }
    : {};
  let text = current;
  for (const path of paths) {
    // A key written twice is removed once per copy: parsers take the last one.
    for (let doc: unknown = raw; present(doc, path); doc = parse(text)) {
      const next = applyEdits(
        text,
        modify(text, path, undefined, modifyOptions)
      );
      if (next === text) break;
      text = next;
    }
  }
  parse(text);
  return text;
}

/** JSONC-aware removeJsonPaths. */
export function removeJsoncPaths(
  current: string | null,
  paths: string[][]
): string | null {
  return removeJsonPaths(current, paths, parseJsonc);
}

/** True when every value the patch would set already holds (deep-merge view). */
function patchSatisfied(existing: unknown, patch: JsonObject): boolean {
  for (const [key, patchValue] of Object.entries(patch)) {
    const existingValue = isPlainObject(existing)
      ? existing[key]
      : (undefined as unknown);
    if (isPlainObject(patchValue) && isPlainObject(existingValue)) {
      if (!patchSatisfied(existingValue, patchValue)) {
        return false;
      }
    } else if (!sameValue(existingValue, patchValue)) {
      return false;
    }
  }
  return true;
}

function tomlScalar(value: unknown): string | null {
  switch (typeof value) {
    case 'string':
      // A JSON string is a valid TOML basic string.
      return JSON.stringify(value);
    case 'number':
      return Number.isFinite(value) ? String(value) : null;
    case 'boolean':
      return String(value);
    default:
      // An array of strings (a command's arguments) is written inline; JSON strings are valid TOML basic strings.
      return Array.isArray(value) &&
        value.every(item => typeof item === 'string')
        ? `[${value.map(item => JSON.stringify(item)).join(', ')}]`
        : null;
  }
}

const TOML_BARE_KEY = /^[A-Za-z0-9_-]+$/;

/**
 * Flatten a patch into `section -> key -> serialized scalar`, where '' is the
 * top-level section and nested objects become dotted table names. Returns null
 * for shapes the line editor can't express (non-scalar leaves, keys that need
 * quoting) — those take the legacy full-rewrite path.
 */
function flattenTomlPatch(
  patch: JsonObject,
  prefix = '',
  out = new Map<string, Map<string, string>>()
): Map<string, Map<string, string>> | null {
  for (const [key, value] of Object.entries(patch)) {
    if (!TOML_BARE_KEY.test(key)) {
      return null;
    }
    if (isPlainObject(value)) {
      const nested = flattenTomlPatch(
        value,
        prefix ? `${prefix}.${key}` : key,
        out
      );
      if (!nested) {
        return null;
      }
    } else {
      const scalar = tomlScalar(value);
      if (scalar === null) {
        return null;
      }
      let section = out.get(prefix);
      if (!section) {
        section = new Map();
        out.set(prefix, section);
      }
      section.set(key, scalar);
    }
  }
  return out;
}

const TOML_HEADER = /^\s*\[\[?\s*([^\]]*?)\s*\]\]?\s*(?:#.*)?$/;

/**
 * The user's file is edited line by line, never re-serialized: assignments the
 * patch sets are replaced or appended inside their table, missing tables are
 * appended at the end, and every other line — comments, quoting, spacing —
 * survives byte-for-byte. The result is re-parsed and checked; anything the
 * editor mishandled (exotic layouts) falls back to a full merge-and-rewrite.
 */
export function mergeToml(current: string | null, patch: JsonObject): string {
  let parsed: JsonObject = {};
  if (current && current.trim()) {
    try {
      parsed = tomlParse(current) as JsonObject;
    } catch (err) {
      throw new Error(parseErrorMessage('TOML', err));
    }
  }
  const legacy = () => `${tomlStringify(deepMerge(parsed, patch))}\n`;
  if (!current || !current.trim()) {
    return legacy();
  }
  if (patchSatisfied(parsed, patch)) {
    return current;
  }
  const flat = flattenTomlPatch(patch);
  if (!flat) {
    return legacy();
  }

  const crlf = current.includes('\r\n');
  const lines = current.split('\n');
  const content = (line: string) =>
    line.endsWith('\r') ? line.slice(0, -1) : line;
  const finish = (line: string, i: number) =>
    i < lines.length && lines[i]?.endsWith('\r') ? `${line}\r` : line;

  const headerAt = (i: number): string | null => {
    const m = content(lines[i]).match(TOML_HEADER);
    if (!m) {
      return null;
    }
    return m[1]
      .split('.')
      .map(s => s.trim())
      .join('.');
  };

  // [start, end) line range of each section's body; '' is the top level.
  const sectionRange = (name: string): [number, number] | null => {
    let start = name === '' ? 0 : -1;
    for (let i = 0; i < lines.length; i++) {
      const header = headerAt(i);
      if (header === null) {
        continue;
      }
      if (start !== -1) {
        return [start, i];
      }
      if (name === '') {
        return [0, i];
      }
      if (header === name) {
        start = i + 1;
      }
    }
    return start === -1 ? null : [start, lines.length];
  };

  const appendSections: string[] = [];
  // Sections are edited independently; insertions go through a per-section
  // splice so earlier line indices stay valid (append-only within a range).
  for (const [name, keys] of flat) {
    const range = sectionRange(name);
    if (!range) {
      appendSections.push(
        `[${name}]`,
        ...[...keys].map(([k, v]) => `${k} = ${v}`)
      );
      continue;
    }
    const [start, end] = range;
    const inserts: string[] = [];
    for (const [key, value] of keys) {
      const assignment = new RegExp(`^(\\s*)${key}\\s*=`);
      let replaced = false;
      for (let i = start; i < end; i++) {
        const m = content(lines[i]).match(assignment);
        if (m) {
          lines[i] = finish(`${m[1]}${key} = ${value}`, i);
          replaced = true;
          break;
        }
      }
      if (!replaced) {
        inserts.push(`${key} = ${value}`);
      }
    }
    if (inserts.length > 0) {
      let at = start;
      for (let i = start; i < end; i++) {
        if (content(lines[i]).trim() !== '') {
          at = i + 1;
        }
      }
      lines.splice(at, 0, ...inserts.map(l => finish(l, at)));
    }
  }
  if (appendSections.length > 0) {
    while (lines.length > 0 && content(lines[lines.length - 1]).trim() === '') {
      lines.pop();
    }
    const eol = crlf ? '\r' : '';
    lines.push(
      ...['', ...appendSections, ''].map(l => (l === '' ? l : `${l}${eol}`))
    );
  }

  const result = lines.join('\n');
  // Full-document check, not just the patched keys: a line that happened to
  // sit inside a multi-line string could have been rewritten, which only a
  // comparison of every value catches.
  try {
    if (sameValue(tomlParse(result), deepMerge(parsed, patch))) {
      return result;
    }
  } catch {
    // fall through to the legacy rewrite
  }
  return legacy();
}

/** A table (or array-of-tables) header's key path, honoring quoted keys: `[a."b.c"]` is `['a', 'b.c']`. */
export function tomlHeaderPath(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('[')) return null;
  const close = trimmed.startsWith('[[') ? ']]' : ']';
  const path: string[] = [];
  let i = close.length;
  const skipSpace = () => {
    while (trimmed[i] === ' ' || trimmed[i] === '\t') i++;
  };
  for (;;) {
    skipSpace();
    const quote = trimmed[i];
    if (quote === '"' || quote === "'") {
      let key = '';
      i++;
      while (i < trimmed.length && trimmed[i] !== quote) {
        if (quote === '"' && trimmed[i] === '\\') {
          key += trimmed[i + 1] ?? '';
          i += 2;
          continue;
        }
        key += trimmed[i++];
      }
      if (trimmed[i] !== quote) return null;
      i++;
      path.push(key);
    } else {
      const match = /^[A-Za-z0-9_-]+/.exec(trimmed.slice(i));
      if (!match) return null;
      path.push(match[0]);
      i += match[0].length;
    }
    skipSpace();
    if (trimmed[i] === '.') {
      i++;
      continue;
    }
    if (!trimmed.startsWith(close, i)) return null;
    const rest = trimmed.slice(i + close.length).trim();
    return rest === '' || rest.startsWith('#') ? path : null;
  }
}

function getPath(doc: JsonObject, path: string[]): unknown {
  let node: unknown = doc;
  for (const key of path) {
    if (!isPlainObject(node)) return undefined;
    node = node[key];
  }
  return node;
}

function withPath(
  doc: JsonObject,
  path: string[],
  value: JsonObject | undefined,
  prune = true
): JsonObject {
  const [head, ...rest] = path;
  const out: JsonObject = { ...doc };
  if (rest.length === 0) {
    if (value === undefined) delete out[head];
    else out[head] = value;
    return out;
  }
  const child = isPlainObject(out[head]) ? (out[head] as JsonObject) : {};
  out[head] = withPath(child, rest, value, prune);
  if (
    prune &&
    value === undefined &&
    Object.keys(out[head] as JsonObject).length === 0
  ) {
    delete out[head];
  }
  return out;
}

function nest(path: string[], value: JsonObject): JsonObject {
  return path.reduceRight<JsonObject>(
    (inner, key) => ({ [key]: inner }),
    value
  );
}

/**
 * Replaces one table (and its sub-tables) with `value`, or removes it when
 * `value` is undefined. Only that table's lines change; the rest of the file
 * keeps its comments and layout. A table written some other way (dotted keys,
 * an inline table) falls back to a full rewrite, as mergeToml does.
 */
function setTomlTable(
  current: string | null,
  path: string[],
  value: JsonObject | undefined
): string {
  let parsed: JsonObject = {};
  if (current && current.trim()) {
    try {
      parsed = tomlParse(current) as JsonObject;
    } catch (err) {
      throw new Error(parseErrorMessage('TOML', err));
    }
  }
  const expected = withPath(parsed, path, value);
  // An explicit `[parent]` header outlives its last child, which is fine too.
  const unpruned = withPath(parsed, path, value, false);
  const block = value === undefined ? '' : tomlStringify(nest(path, value));
  if (sameValue(getPath(parsed, path), value)) {
    return current ?? block;
  }
  if (!current || !current.trim()) {
    return value === undefined ? (current ?? '') : block;
  }
  const lines = current.split('\n');
  const within = (header: string[] | null) =>
    header !== null &&
    header.length >= path.length &&
    path.every((key, idx) => header[idx] === key);
  // Lines of the table being replaced are dropped, except a trailing run of
  // comments and blank lines, which belongs to whatever header follows.
  const kept: string[] = [];
  let first = -1;
  let removed: string[] = [];
  let inside = false;
  const leave = () => {
    let tail = removed.length;
    while (tail > 0 && /^\s*(#.*)?\r?$/.test(removed[tail - 1])) tail--;
    kept.push(...removed.slice(tail));
    removed = [];
  };
  for (const line of lines) {
    const header = tomlHeaderPath(line.replace(/\r$/, ''));
    if (header !== null) {
      const next = within(header);
      if (inside && !next) leave();
      inside = next;
      if (inside && first === -1) first = kept.length;
    }
    if (inside) removed.push(line);
    else kept.push(line);
  }
  if (inside) leave();
  // Lines keep their own `\r`, so new lines in a CRLF file need one too.
  const cr = current.includes('\r\n') ? '\r' : '';
  const blockLines = block
    ? block
        .replace(/\n$/, '')
        .split('\n')
        .map(line => `${line}${cr}`)
    : [];
  if (first === -1) {
    while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop();
    if (blockLines.length) kept.push(cr, ...blockLines);
    kept.push('');
  } else {
    const before = kept.slice(0, first);
    const after = kept.slice(first);
    const gap =
      blockLines.length && after.length && after[0].trim() !== '' ? [cr] : [];
    // A removed table leaves no doubled blank line at the seam.
    if (
      !blockLines.length &&
      before.length &&
      after.length &&
      before[before.length - 1].trim() === '' &&
      after[0].trim() === ''
    ) {
      after.shift();
    }
    kept.length = 0;
    kept.push(...before, ...blockLines, ...gap, ...after);
  }
  const result = kept.join('\n');
  try {
    const reparsed = tomlParse(result);
    if (sameValue(reparsed, expected) || sameValue(reparsed, unpruned)) {
      return result;
    }
  } catch {
    // fall through to the full rewrite
  }
  return `${tomlStringify(expected)}\n`;
}

/** Writes `value` as the table at `path` (e.g. `['mcp_servers', 'kit']`). */
export function upsertTomlTable(
  current: string | null,
  path: string[],
  value: JsonObject
): string {
  return setTomlTable(current, path, value);
}

/** Removes the table at `path` and its sub-tables; a file without it comes back unchanged. */
export function removeTomlTable(
  current: string | null,
  path: string[]
): string | null {
  if (current === null) return null;
  return setTomlTable(current, path, undefined);
}

export const MANAGED_BLOCK_START = '# >>> vercel ai-gateway >>>';
export const MANAGED_BLOCK_END = '# <<< vercel ai-gateway <<<';

export function upsertManagedBlock(
  current: string | null,
  body: string
): string {
  const block = `${MANAGED_BLOCK_START}\n${body}\n${MANAGED_BLOCK_END}`;
  const existing = current ?? '';
  const start = existing.indexOf(MANAGED_BLOCK_START);
  const end = existing.indexOf(MANAGED_BLOCK_END);
  if (start !== -1 && end !== -1 && end > start) {
    const before = existing.slice(0, start);
    const after = existing.slice(end + MANAGED_BLOCK_END.length);
    return `${before}${block}${after}`;
  }
  if (existing.length === 0) {
    return `${block}\n`;
  }
  // Keep one blank line between existing content and the appended block so
  // it reads as its own section rather than a tail of the previous one.
  const prefix = existing.endsWith('\n\n')
    ? ''
    : existing.endsWith('\n')
      ? '\n'
      : '\n\n';
  return `${existing}${prefix}${block}\n`;
}

/**
 * Publishes a fully-written temp file to `destination` without clobbering:
 * hard-link (fails atomically if the destination exists), then always remove
 * the temp. Returns false when the destination already existed.
 */
export async function publishNoClobber(
  temporary: string,
  destination: string
): Promise<boolean> {
  try {
    await link(temporary, destination);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false;
    }
    throw error;
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

const isMissing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === 'ENOENT';

export function withinConfigRoot(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function realPathAllowMissing(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!isMissing(error) || dirname(path) === path) throw error;
    // A dangling symlink is not a missing directory we can safely create.
    if (await isSymlink(path)) throw error;
    // `..` out of a folder that isn't there: reading the path fails, and joining it would name another file.
    const name = basename(path);
    if (name === '..' || name === '.') throw new AmbiguousConfigPathError();
    return join(await realPathAllowMissing(dirname(path)), name);
  }
}

export class AmbiguousConfigPathError extends Error {
  constructor() {
    super(
      "Refusing to write through a path that steps out of a folder that doesn't exist. Use a path without '..'."
    );
    this.name = 'AmbiguousConfigPathError';
  }
}

export class UnsafeConfigPathError extends Error {
  constructor() {
    super(
      'Refusing to write a credential through a symlink. Use a regular file inside the config directory.'
    );
    this.name = 'UnsafeConfigPathError';
  }
}

/**
 * Resolve the parent before writing; never publish a credential through a symlink or outside its configured root.
 * The parent is resolved by the filesystem, a symlink before any `..` after it, as reading the path does: the file
 * written is the one a plan read, never the one `..` names lexically.
 */
export async function configWriteTarget(
  path: string,
  mode?: number,
  root?: string
): Promise<string> {
  // Absolute, but not normalized: `resolve` would collapse `link/..` before the link is followed.
  const absolute = isAbsolute(path) ? path : `${process.cwd()}${sep}${path}`;
  const directory = await realPathAllowMissing(dirname(absolute));
  const target = join(directory, basename(absolute));
  if (mode !== undefined) {
    if (
      (await isSymlink(target)) ||
      (root &&
        !withinConfigRoot(await realPathAllowMissing(resolve(root)), target))
    ) {
      throw new UnsafeConfigPathError();
    }
    return target;
  }
  // Preserve support for symlinked non-secret configuration without replacing the link.
  return (await isSymlink(target)) ? realpath(target) : target;
}

export async function ensureMode(
  path: string,
  mode: number,
  root?: string
): Promise<void> {
  const target = await configWriteTarget(path, mode, root);
  if (process.platform === 'win32') return; // chmod cannot set an owner-only Windows ACL.
  let handle;
  try {
    handle = await open(
      target,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile())
      throw new Error('The config path is not a regular file.');
    if ((info.mode & 0o777) !== mode) await handle.chmod(mode);
  } finally {
    await handle.close();
  }
}

export async function writeConfigFile(
  path: string,
  content: string | Uint8Array,
  mode?: number,
  root?: string
): Promise<void> {
  const target = await configWriteTarget(path, mode, root);
  const dir = dirname(target);
  await mkdir(dir, { recursive: true });
  const existing = await lstat(target).catch(error => {
    if (isMissing(error)) return undefined;
    throw error;
  });
  if (existing && !existing.isFile())
    throw new Error('The config path is not a regular file.');
  if (process.platform === 'win32') {
    return writeConfigFileOnWindows(target, content, mode, existing);
  }
  let finalMode =
    mode ?? (existing ? existing.mode & 0o777 : 0o666 & ~process.umask());
  // A replacement or an owner-only file is made in a folder of this process's alone, then renamed into place: in
  // its target's folder, whose ACL anyone may have, someone could open it while it's empty and keep reading it once
  // it's filled, whatever its ACL becomes. A new file of any other mode is its folder's to say: made beside it.
  const staged = existing !== undefined || (finalMode & 0o077) === 0;
  const staging = staged ? await mkdtemp(join(dir, '.agent-setup-')) : null;
  let temporary: string | undefined;
  try {
    if (staging) await privateDirectory(staging);
    temporary = staging
      ? join(staging, 'file')
      : join(dir, `.agent-setup-${randomUUID()}.tmp`);
    // Empty until its group, mode and ACL are the file's.
    const handle = await open(temporary, 'wx', 0o600);
    try {
      // A new file takes the directory's or the process's group, not the one it replaces: keep the old
      // file's group, so its group bits keep meaning the same people. Where that group can't be kept,
      // give the group nothing, never a broader group's access to whatever tokens the file holds.
      if (existing) {
        const made = await handle.stat();
        if (made.gid !== existing.gid) {
          try {
            await handle.chown(made.uid, existing.gid);
          } catch {
            finalMode &= ~0o070;
          }
        }
      }
      await handle.chmod(finalMode);
      // The replacement takes its directory's ACL, not the file's: give it the one it should have, or stop. A new
      // owner-only file takes none of its directory's either.
      await keepAccessList(existing ? target : null, temporary, finalMode);
      await handle.writeFile(content);
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
  } finally {
    if (temporary !== undefined) {
      await unlink(temporary).catch(error => {
        if (!isMissing(error)) throw error;
      });
    }
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

/**
 * Windows, where a mode sets no DACL and a file made beside another takes its directory's entries, not the
 * other's. An owner-only file is written beside its target with a DACL for this user alone, set before its bytes,
 * and renamed over it: like an owner-only replacement elsewhere, it keeps no grant of the old file's. Any other
 * replacement is written in place, keeping the file's own DACL; a new file takes its directory's, as any does.
 */
async function writeConfigFileOnWindows(
  target: string,
  content: string | Uint8Array,
  mode: number | undefined,
  existing: Stats | undefined
): Promise<void> {
  const ownerOnly = mode !== undefined && (mode & 0o077) === 0;
  if (existing && !ownerOnly) {
    const handle = await open(target, 'r+');
    try {
      await handle.truncate(0);
      await handle.writeFile(content);
    } finally {
      await handle.close();
    }
    return;
  }
  // An owner-only file is made in a folder whose DACL is this user's alone, so it inherits nothing else even for
  // the moment before its own DACL is set.
  const staging = ownerOnly
    ? await mkdtemp(join(dirname(target), '.agent-setup-'))
    : null;
  let temporary: string | undefined;
  try {
    if (staging) await privateDirectory(staging);
    temporary = staging
      ? join(staging, 'file')
      : join(dirname(target), `.agent-setup-${randomUUID()}.tmp`);
    const handle = await open(temporary, 'wx', mode ?? 0o666);
    try {
      if (ownerOnly) await ownerOnlyOnWindows(temporary);
      await handle.writeFile(content);
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
  } finally {
    if (temporary !== undefined) {
      await unlink(temporary).catch(error => {
        if (!isMissing(error)) throw error;
      });
    }
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

/**
 * Removes keys or tables at the given paths (e.g. `['model_providers', 'vercel', 'env_key']`), keeping the rest of the
 * file as written. A table goes as removeTomlTable takes it out (comments right before the next header stay with it);
 * a key goes line by line, written as an assignment in its table or as dotted keys in a parent table. The result is
 * re-parsed and checked, and anything the line editor can't express falls back to a full rewrite. Paths that aren't
 * there are ignored; a file with none of them comes back unchanged.
 */
export function removeTomlPaths(
  current: string | null,
  paths: string[][]
): string | null {
  if (current === null) return null;
  let parsed: JsonObject;
  try {
    parsed = tomlParse(current) as JsonObject;
  } catch (err) {
    throw new Error(parseErrorMessage('TOML', err));
  }
  const expected = parsed;
  const tables: string[][] = [];
  const keys: string[][] = [];
  for (const path of paths) {
    let node: unknown = expected;
    for (const key of path.slice(0, -1))
      node = isPlainObject(node) ? node[key] : undefined;
    const last = path[path.length - 1];
    if (!isPlainObject(node) || !(last in node)) continue;
    (isPlainObject(node[last]) ? tables : keys).push(path);
    delete node[last];
  }
  if (!tables.length && !keys.length) return current;

  const content = (line: string) =>
    line.endsWith('\r') ? line.slice(0, -1) : line;
  const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let lines = current.split('\n');
  // Keys as assignments, and tables as dotted keys, in their parent table.
  for (const path of [...keys, ...tables]) {
    const parent = path.slice(0, -1);
    const key = new RegExp(
      `^\\s*${escapeRegExp(path[path.length - 1])}\\s*${tables.includes(path) ? '\\.' : '='}`
    );
    let section: string[] = [];
    lines = lines.filter(line => {
      const header = tomlHeaderPath(content(line));
      if (header !== null) {
        section = header;
        return true;
      }
      return !(
        section.length === parent.length &&
        section.every((part, i) => part === parent[i]) &&
        key.test(content(line))
      );
    });
  }
  let result = lines.join('\n');
  // removeTomlTable also drops a parent table it left empty, so that's a match too.
  const copy = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(copy)
      : isPlainObject(value)
        ? Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, copy(item)])
          )
        : value;
  const pruned = copy(expected);
  for (const path of [...keys, ...tables]) {
    for (let depth = path.length - 1; depth > 0; depth--) {
      let node: unknown = pruned;
      for (const key of path.slice(0, depth - 1))
        node = isPlainObject(node) ? node[key] : undefined;
      const key = path[depth - 1];
      if (!isPlainObject(node) || !isPlainObject(node[key])) break;
      if (Object.keys(node[key] as JsonObject).length) break;
      delete node[key];
    }
  }
  try {
    // Tables written as their own `[header]`.
    for (const path of tables) result = removeTomlTable(result, path) ?? result;
    const reparsed = tomlParse(result);
    if (sameValue(reparsed, expected) || sameValue(reparsed, pruned))
      return result;
  } catch {
    // fall through to the full rewrite
  }
  return `${tomlStringify(expected)}\n`;
}

/** `current` without the managed block, and the blank line upsertManagedBlock put before it, when there is one. */
export function removeManagedBlock(current: string): string {
  const start = current.indexOf(MANAGED_BLOCK_START);
  const end = current.indexOf(MANAGED_BLOCK_END);
  if (start === -1 || end === -1 || end <= start) return current;
  const before = current.slice(0, start).replace(/\n\n$/, '\n');
  const after = current
    .slice(end + MANAGED_BLOCK_END.length)
    .replace(/^\n/, '');
  return `${before}${after}`;
}

/** Where the block marked `name` (`# >>> name >>>` to `# <<< name <<<`, each on its own line) is in `lines`. */
function markedBlockRange(
  lines: string[],
  name: string
): [number, number] | null {
  const content = (line: string) => line.replace(/\r$/, '');
  const start = lines.findIndex(line => content(line) === `# >>> ${name} >>>`);
  if (start === -1) return null;
  const end = lines.findIndex(
    (line, i) => i > start && content(line) === `# <<< ${name} <<<`
  );
  return end === -1 ? null : [start, end];
}

const exportedName = (line: string) =>
  /^(?:export|set -gx) ([A-Za-z_][A-Za-z0-9_]*)[ =]/.exec(line.trim())?.[1];

/** The variables each of the named marker blocks in `current` exports, for the blocks that are there. */
export function markedEnvBlocks(
  current: string | null,
  names: readonly string[]
): Array<{ name: string; exports: string[] }> {
  if (!current) return [];
  const lines = current.split('\n');
  return names.flatMap(name => {
    const range = markedBlockRange(lines, name);
    if (!range) return [];
    const exports = lines
      .slice(range[0] + 1, range[1])
      .flatMap(line => exportedName(line) ?? []);
    return [{ name, exports }];
  });
}

/**
 * `current` without the named marker blocks' exports of `variables`. A block left with no exports goes entirely,
 * with the blank line before it when that would leave two; every other line of the file stays.
 */
export function removeMarkedEnvBlocks(
  current: string,
  names: readonly string[],
  variables: ReadonlySet<string>
): string {
  const lines = current.split('\n');
  let changed = false;
  for (const name of names) {
    const range = markedBlockRange(lines, name);
    if (!range) continue;
    const [start, end] = range;
    const body = lines.slice(start + 1, end);
    const kept = body.filter(line => {
      const exported = exportedName(line);
      return !(exported && variables.has(exported));
    });
    if (kept.length === body.length) continue;
    changed = true;
    if (kept.some(line => exportedName(line))) {
      lines.splice(start + 1, body.length, ...kept);
      continue;
    }
    let from = start;
    const to = end + 1;
    if (
      from > 0 &&
      lines[from - 1].trim() === '' &&
      (to >= lines.length || lines[to].trim() === '')
    )
      from--;
    lines.splice(from, to - from);
  }
  return changed ? lines.join('\n') : current;
}
