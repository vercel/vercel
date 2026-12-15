// Wrap a value in single quotes only when it contains characters the shell
// would otherwise interpret, so printed next-page commands stay copy-pasteable.
export function quoteArg(value: string): string {
  if (/^[A-Za-z0-9_./@:-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const PLACEHOLDERS = new Set([
  '<API>',
  '<FILE>',
  '<NAME>',
  '<PROJECT>',
  '<SCOPE>',
  '<TEAM>',
]);

// cmd reads double quotes but not single ones, and expands %VAR% and !VAR!
// inside them. PowerShell expands $ and ` inside them, ends them at a curly
// quote, and passes an argument without a space on to vercel.cmd unquoted.
// So an argument with one of those characters, or with a backslash that
// would escape the closing quote, can't be printed safely for Windows.
export function quoteWindowsArg(value: string): string | undefined {
  if (PLACEHOLDERS.has(value)) return quoteArg(value);
  if (/^[A-Za-z0-9_./\\:=+-]+$/.test(value)) return value;
  if (
    /[%!^&|<>"'`$()\u2018-\u201f\p{Cc}]/u.test(value) ||
    value.endsWith('\\')
  ) {
    return undefined;
  }
  return `"${value}"`;
}
