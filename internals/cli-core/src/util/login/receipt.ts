import chalk from 'chalk';

/** The approved first-sign-in transcript. Commands remain intact when prose wraps. */
export function formatSignInReceipt({
  username,
  introduction = false,
  columns = 80,
  color = true,
}: {
  username?: string;
  introduction?: boolean;
  columns?: number;
  color?: boolean;
} = {}): string {
  const bold = (text: string) => (color ? chalk.bold(text) : text);
  const command = (text: string) => (color ? chalk.cyan(text) : text);
  const marker = color ? chalk.green('✓') : '✓';
  // Only a current-session username matching its selector grammar is a headline.
  const identity =
    username && /^[a-zA-Z0-9_-]+$/.test(username)
      ? `Logged in as ${username}`
      : 'Logged in';
  const lines = ['', `${marker} ${bold(identity)}`];
  if (!introduction) return lines.join('\n') + '\n';

  function prose(text: string) {
    const width = Math.max(20, Math.min(60, columns) - 4);
    let line = '';
    for (const word of text.split(' ')) {
      if (line && line.length + word.length + 1 > width) {
        lines.push('    ' + line);
        line = '';
      }
      line += (line ? ' ' : '') + word;
    }
    lines.push('    ' + line);
  }
  lines.push('', '  ' + bold('Next steps:'));
  prose('Deploy your app or backend:');
  lines.push('    ' + command('vercel deploy'), '');
  prose('Use AI Gateway models in your coding agent:');
  prose('No token markup. One bill across providers.');
  lines.push('    ' + command('vercel ai-gateway setup'), '');
  prose('Add AI models to your app with one API Key:');
  prose('Track costs, set budgets, and use provider fallbacks.');
  lines.push('    ' + command('vercel ai-gateway api-keys create'), '');
  prose('Find a domain for your project:');
  lines.push('    vercel domains search <QUERY>', '');
  lines.push('  Browse all commands:', '  ' + command('vercel help'));
  return lines.join('\n') + '\n';
}
