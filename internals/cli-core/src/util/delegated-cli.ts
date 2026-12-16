/**
 * The last value given for one of `names` in `args` (`--scope acme` or
 * `--scope=acme`), for a command that hands its arguments to another
 * package's CLI, as `vercel sandbox` and `vercel board` do.
 */
export function getFlagValue(args: string[], names: string[]) {
  let value: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const [option, inlineValue] = arg.split('=', 2);

    if (!names.includes(option)) {
      continue;
    }

    if (inlineValue !== undefined) {
      value = inlineValue;
      continue;
    }

    if (i + 1 < args.length) {
      value = args[i + 1];
      i++;
    }
  }

  return value;
}
