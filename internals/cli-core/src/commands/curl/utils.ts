import { normalizeFlagName } from '../../util/redact-args';

/** curl's short options that take a value, attached (`-Hx`) or next. */
export const CURL_SHORT_OPTIONS_WITH_VALUE = 'EKCbcdDFPHhmoUQreXYytzTuAwx';

// Long options that take the next argument as their value, even when it
// starts with "-": the long forms of the short options above, and the
// options that carry credentials or request content.
const CURL_LONG_OPTIONS_WITH_VALUE = new Set([
  '--aws-sigv4',
  '--cert',
  '--config',
  '--continue-at',
  '--cookie',
  '--cookie-jar',
  '--data',
  '--data-ascii',
  '--data-binary',
  '--data-raw',
  '--data-urlencode',
  '--dump-header',
  '--form',
  '--form-string',
  '--ftp-port',
  '--header',
  '--json',
  '--key',
  '--max-time',
  '--oauth2-bearer',
  '--output',
  '--pass',
  '--proxy',
  '--proxy-cert',
  '--proxy-header',
  '--proxy-key',
  '--proxy-pass',
  '--proxy-user',
  '--quote',
  '--range',
  '--referer',
  '--request',
  '--speed-limit',
  '--speed-time',
  '--telnet-option',
  '--time-cond',
  '--upload-file',
  '--url',
  '--url-query',
  '--user',
  '--user-agent',
  '--variable',
  '--write-out',
]);

// What an option name looks like. Anything else is a value, even when it
// starts with "-", such as an inline PEM body.
const LONG_OPTION_NAME = /^--[A-Za-z0-9][A-Za-z0-9.-]*$/;
const SHORT_OPTIONS = /^-[A-Za-z0-9:#]+$/;

const REDACTED = '[REDACTED]';

const HEADER_OPTIONS = new Set(['--header', '-H', '--proxy-header']);

// The request target. It is also printed as the "Target URL" debug line.
const KEPT_VALUE_OPTIONS = new Set(['--url']);

const HEADER_NAME = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):/;

function redactValue(value: string, option: string | undefined): string {
  if (option !== undefined && KEPT_VALUE_OPTIONS.has(option)) {
    return value;
  }
  if (option !== undefined && HEADER_OPTIONS.has(option)) {
    const name = HEADER_NAME.exec(value)?.[1];
    if (name) {
      return `${name}: ${REDACTED}`;
    }
  }
  return REDACTED;
}

/**
 * Prepares curl arguments for debug output: option names stay, and their
 * values (credentials, header values, request bodies) become `[REDACTED]`.
 * A header keeps its name, and `--url` keeps the request target.
 */
export function redactCurlArgs(args: string[]): string[] {
  const out: string[] = [];
  // The option the next argument may be the value of.
  let option: string | undefined;
  // Whether that option is known to take the next argument.
  let takesNext = false;
  for (const arg of args) {
    if (takesNext) {
      out.push(redactValue(arg, option));
      option = undefined;
      takesNext = false;
      continue;
    }

    const name = normalizeFlagName(arg);
    if (LONG_OPTION_NAME.test(name)) {
      if (arg.includes('=')) {
        out.push(`${name}=${redactValue(arg.slice(name.length + 1), name)}`);
        option = undefined;
      } else {
        out.push(name);
        option = name;
        takesNext = CURL_LONG_OPTIONS_WITH_VALUE.has(name);
      }
      continue;
    }

    if (arg !== '--' && SHORT_OPTIONS.test(arg.slice(0, 2))) {
      option = undefined;
      let short = SHORT_OPTIONS.test(arg) ? arg : REDACTED;
      for (let i = 1; i < arg.length; i++) {
        if (!CURL_SHORT_OPTIONS_WITH_VALUE.includes(arg[i])) continue;
        const letter = `-${arg[i]}`;
        if (i === arg.length - 1) {
          option = letter;
          takesNext = true;
        } else {
          short = `${arg.slice(0, i + 1)}${redactValue(arg.slice(i + 1), letter)}`;
        }
        break;
      }
      out.push(short);
      continue;
    }

    out.push(arg === '--' ? arg : redactValue(arg, option));
    option = undefined;
  }
  return out;
}

export const requoteArgs = (arg: string): string => {
  if (arg.includes(' ')) {
    if (arg.includes('"')) {
      return `'${arg}'`;
    } else {
      return `"${arg}"`;
    }
  }
  return arg;
};
