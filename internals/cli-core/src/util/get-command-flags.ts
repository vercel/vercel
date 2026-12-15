import { TOKEN_PLACEHOLDER } from './redact-args';

/* 
    This function returns the provided arguments from a command in a string format.

    Example: if `argv` is { '--debug': true, '--all': true, '--scope': 'zeit' },
    the output will be '--debug --all --scope zeit'.

    Flags can be excluded using the `excludeFlags` param. The `--token` value is
    never printed: it is dropped, or, when `--api` is kept, replaced with
    `VERCEL_TOKEN` (see `stripSensitiveAuthArgs`).
*/
export default function getCommandFlags(
  argv: { [key: string]: any },
  excludeFlags: string[] = []
) {
  const keepToken =
    typeof argv['--token'] === 'string' &&
    argv['--api'] !== undefined &&
    !excludeFlags.includes('--api') &&
    !excludeFlags.includes('--token');
  const flags = Object.keys(argv)
    .filter(
      key => (key !== '--token' || keepToken) && !excludeFlags.includes(key)
    )
    .map(key =>
      key === '--token'
        ? `--token ${TOKEN_PLACEHOLDER}`
        : `${key}${typeof argv[key] !== 'boolean' ? ' ' + argv[key] : ''}`
    );

  return flags.length > 0 ? ` ${flags.join(' ')}` : '';
}
