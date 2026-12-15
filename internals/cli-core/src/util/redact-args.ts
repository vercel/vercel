import { quoteArg } from './flags/quote-arg';

// `--rw-token` and `--oidc-token` carry Blob credentials on `vercel blob`.
const SENSITIVE_AUTH_FLAG_NAMES = new Set([
  '--token',
  '-t',
  '--rw-token',
  '--oidc-token',
]);

// The credentials `vercel blob` accepts as options choose the store a command
// acts on. A suggested command keeps the option and names the variable that
// holds its value: without the option, the command would run with whatever
// credentials are in the environment, against another store.
const BLOB_CREDENTIAL_PLACEHOLDERS = new Map([
  ['--rw-token', 'BLOB_READ_WRITE_TOKEN'],
  ['--oidc-token', 'VERCEL_OIDC_TOKEN'],
]);

// Quoted so a shell reads the placeholder as one argument.
const ENV_VALUE_PLACEHOLDER = '"<value>"';

/** Matches a Vercel Flags SDK key such as `vf_server_…`. */
export const SDK_KEY_PATTERN = /^vf_(?:server|client)_/;

// Deployment Environment Variables (`-e KEY=VALUE`). Other commands use `-e`
// for `--environment`, whose values never contain "=", so they pass through.
const ENV_PAIR_FLAG_NAMES = new Set(['--env', '-e', '--build-env', '-b']);

// A value such as `-5` still belongs to `--value`; flags start with a letter.
const FLAG_LIKE = /^--?[A-Za-z]/;

const GLOBAL_STRING_FLAG_NAMES = new Set([
  '--cwd',
  '--local-config',
  '-A',
  '--global-config',
  '-Q',
  '--scope',
  '-S',
  '--team',
  '-T',
  '--api',
]);

// A token attached to `-t`, whatever it contains (`-tvca_abc`, `-tAbC`).
const ATTACHED_TOKEN = /^-t[^-=]/;

// `arg` reads `-dt` as `-d -t`: only a cluster's last flag takes the next
// argument, and a value-taking flag earlier in it has the rest attached.
const SHORT_FLAG_CLUSTER = /^-[A-Za-z]{2,}$/;

/**
 * The value a suggested command passes to `--token` in place of the login
 * token, when the command line also has `--api`. Like the Blob placeholders,
 * it names the variable that holds the value. It isn't a valid token, so a
 * suggestion run unchanged fails instead of using another credential.
 */
export const TOKEN_PLACEHOLDER = 'VERCEL_TOKEN';

/** Whether argv points the CLI at another API with `--api`, before any `--`. */
function hasApiArg(args: string[]): boolean {
  for (const arg of args) {
    if (arg === '--') return false;
    if (normalizeFlagName(arg) === '--api') return true;
  }
  return false;
}

/**
 * Whether argv passes a Vercel login token (`--token`, `-t`, a token attached
 * to `-t`, or `t` inside combined short flags) before any `--`.
 */
export function hasTokenArg(args: string[]): boolean {
  for (const arg of args) {
    if (arg === '--') return false;
    const name = normalizeFlagName(arg);
    if (name === '--token' || name === '-t' || ATTACHED_TOKEN.test(arg)) {
      return true;
    }
    if (SHORT_FLAG_CLUSTER.test(arg) && arg.slice(1).indexOf('t') > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Normalizes a flag token to just its flag name (e.g. "--token=abc" -> "--token").
 */
export function normalizeFlagName(flag: string): string {
  if (flag.includes('=')) {
    return flag.slice(0, flag.indexOf('='));
  }
  return flag;
}

// The placeholder `--create-if-missing` suggestions use (ENV_VALUE_PLACEHOLDER
// in `deploy/create-if-missing-command`), which deploy rejects until replaced.
export const ENV_PLACEHOLDER = '<VALUE>';

// `KEY=VALUE` becomes `KEY=<VALUE>`. A bare `KEY` would read the value from the
// shell, which can silently differ from the one typed.
function withoutEnvValue(pair: string): string {
  const equals = pair.indexOf('=');
  return equals < 0 || equals === pair.length - 1
    ? pair
    : `${pair.slice(0, equals + 1)}${ENV_PLACEHOLDER}`;
}

/**
 * Quotes an argument holding the Environment Variable placeholder, where a
 * shell would read `<` and `>` as redirection. For suggestions that join
 * arguments without quoting them; other arguments pass through as they are.
 */
export function quoteEnvPlaceholder(arg: string): string {
  return arg.endsWith(`=${ENV_PLACEHOLDER}`) ? quoteArg(arg) : arg;
}

// Auth flags between `--value` and its value are dropped by their own branches.
function isAuthArg(arg: string): boolean {
  if (SENSITIVE_AUTH_FLAG_NAMES.has(normalizeFlagName(arg))) return true;
  if (ATTACHED_TOKEN.test(arg)) return true;
  return SHORT_FLAG_CLUSTER.test(arg) && arg.indexOf('t') > 1;
}

// Argv tokens that hold a value no output can repeat. `vercel env set`
// registers its `NAME=VALUE` arguments here.
const protectedArgs = new Set<string>();

/** Registers argv tokens that `stripSensitiveAuthArgs` replaces with `NAME=<VALUE>`. */
export function protectArgValues(args: readonly string[]): void {
  for (const arg of args) protectedArgs.add(arg);
}

/** Forgets the registered tokens, for tests that run many commands. */
export function resetProtectedArgValues(): void {
  protectedArgs.clear();
}

/**
 * Removes secrets from argv-like lists before they are shown in a suggested
 * command: auth flags and their values, and Environment Variable values
 * (`-e KEY=VALUE` becomes `-e KEY=<VALUE>`, `--value VALUE` becomes
 * `--value "<value>"`), including inside combined short flags
 * (`-dt TOKEN`, `-ye KEY=VALUE`). Arguments after `--` belong to another
 * program, so only auth flags are removed there.
 *
 * Note: `--token`/`-t`, `--rw-token` and `--oidc-token` are String flags and
 * always consume the next argv token when passed without "=", even if that
 * token starts with "-".
 *
 * `--sdk-key` takes no value, so a value attached to it (`--sdk-key=<key>`) and
 * any argument that looks like an SDK key are dropped as well.
 *
 * A Blob credential (`--rw-token`, `--oidc-token`) keeps its option, with the
 * name of the variable that holds it in place of the value, so the command
 * can't silently fall back to other credentials.
 *
 * The login token (`--token`, `-t`) is removed, unless the command line also
 * has `--api`: then it becomes `--token VERCEL_TOKEN`, once, where the token
 * was. Without it, a suggestion that keeps `--api` would send `VERCEL_TOKEN`
 * from the environment or the saved login to that API instead of the token
 * this run used.
 */
export function stripSensitiveAuthArgs(args: string[]): string[] {
  const out: string[] = [];
  let passthrough = false;
  let valuePending = false;
  const keepToken = hasApiArg(args);
  let tokenKept = false;
  const removeToken = () => {
    if (keepToken && !tokenKept) {
      out.push('--token', TOKEN_PLACEHOLDER);
      tokenKept = true;
    }
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (protectedArgs.has(arg)) {
      out.push(withoutEnvValue(arg));
      continue;
    }
    if (arg === '--') passthrough = true;
    if (valuePending && !passthrough && !isAuthArg(arg)) {
      if (!FLAG_LIKE.test(arg)) {
        valuePending = false;
        out.push(ENV_VALUE_PLACEHOLDER);
        continue;
      }
      const name = normalizeFlagName(arg);
      if (
        !arg.includes('=') &&
        GLOBAL_STRING_FLAG_NAMES.has(name) &&
        i + 1 < args.length
      ) {
        out.push(arg, args[++i]);
        continue;
      }
    }
    if (
      !passthrough &&
      (arg.startsWith('--sdk-key=') || SDK_KEY_PATTERN.test(arg))
    ) {
      continue;
    }
    if (!passthrough && ATTACHED_TOKEN.test(arg)) {
      // Letters alone can also read as `-t` followed by flags (`-td`), which
      // the parser rejects, so the next argument may be the token too.
      if (SHORT_FLAG_CLUSTER.test(arg) && i + 1 < args.length) i++;
      removeToken();
      continue;
    }
    if (!passthrough && SHORT_FLAG_CLUSTER.test(arg)) {
      const letters = arg.slice(1);
      const token = letters.indexOf('t');
      if (token > 0) {
        // Flags before `t` stay. The token is attached to it, or is the next
        // argument when `t` ends the cluster.
        out.push(`-${letters.slice(0, token)}`);
        if (token === letters.length - 1 && i + 1 < args.length) i++;
        removeToken();
        continue;
      }
      out.push(arg);
      const last = `-${letters[letters.length - 1]}`;
      if (
        ENV_PAIR_FLAG_NAMES.has(last) &&
        i + 1 < args.length &&
        !args[i + 1].startsWith('-')
      ) {
        out.push(withoutEnvValue(args[++i]));
      }
      continue;
    }
    const name = normalizeFlagName(arg);
    const blobCredential = BLOB_CREDENTIAL_PLACEHOLDERS.get(name);
    if (blobCredential !== undefined) {
      if (arg.includes('=')) {
        out.push(`${name}=${blobCredential}`);
      } else {
        out.push(arg);
        if (i + 1 < args.length) {
          out.push(blobCredential);
          i++;
        }
      }
      continue;
    }
    if (SENSITIVE_AUTH_FLAG_NAMES.has(name)) {
      if (!arg.includes('=') && i + 1 < args.length) {
        i++;
      }
      // After `--`, the token belongs to another program: just remove it.
      if (!passthrough) removeToken();
      continue;
    }
    if (!passthrough && ENV_PAIR_FLAG_NAMES.has(name)) {
      if (arg.includes('=')) {
        out.push(`${name}=${withoutEnvValue(arg.slice(name.length + 1))}`);
        continue;
      }
      out.push(arg);
      // `arg` rejects a value that starts with "-", so a flag here is checked
      // on its own and a `--token` after `-e` is still removed.
      if (i + 1 < args.length && !args[i + 1].startsWith('-')) {
        out.push(withoutEnvValue(args[++i]));
      }
      continue;
    }
    if (!passthrough && name === '--value') {
      if (arg.includes('=')) {
        out.push(`--value=${ENV_VALUE_PLACEHOLDER}`);
      } else {
        out.push(arg);
        valuePending = true;
      }
      continue;
    }
    out.push(arg);
  }
  return out;
}
