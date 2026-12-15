// Offline developer preview: production artwork and receipt, without OAuth or config access.
import readline from 'node:readline';
import ciInfo from 'ci-info';
import { createSignInWelcome } from '../src/util/output/sign-in-welcome';
import { createWelcomeThemeInput } from '../src/util/login/welcome-theme';
import { formatSignInReceipt } from '../src/util/login/receipt';
import { countRows } from '../src/util/output/wait';

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  process.stdout.write(
    'Offline sign-in preview (no account or config access)\n\n' +
      'pnpm exec tsx scripts/preview-login.ts [--wait=3|8|20]\n\n' +
      'Ctrl+C cancels. The wait starts after the instructions appear.\n'
  );
} else if (
  args.length > 1 ||
  args.some(arg => !/^--wait=(3|8|20)$/.test(arg))
) {
  process.stderr.write('Use --wait=3, --wait=8, or --wait=20.\n');
  process.exitCode = 1;
} else {
  await preview(Number(args[0]?.split('=')[1] ?? 8));
}

async function preview(seconds: number) {
  const stream = process.stderr;
  const env = process.env;
  const color =
    stream.isTTY === true && !env.NO_COLOR && env.FORCE_COLOR !== '0';
  const receipt = formatSignInReceipt({
    username: 'demo-user',
    introduction: true,
    columns: stream.columns,
    color,
  });
  stream.write('Local sign-in simulation (no account is accessed)\n');
  const instructions =
    '\n  Visit https://vercel.com/oauth/device?user_code=DEMO-ONLY\n\n';
  const footerRows = countRows(instructions.slice(0, -1), stream.columns);
  if (
    !process.stdin.isTTY ||
    !color ||
    ciInfo.isCI ||
    env.TERM === 'dumb' ||
    env.NO_MOTION === '1' ||
    env.REDUCE_MOTION === '1' ||
    env.VERCEL_ACCESSIBLE === '1' ||
    stream.columns < 31 ||
    stream.rows < 16 ||
    9 + footerRows >= stream.rows
  ) {
    stream.write(receipt);
    return;
  }

  const theme = createWelcomeThemeInput(process.stdin, stream);
  const input = readline.createInterface({
    input: theme?.input ?? process.stdin,
    terminal: true,
  });
  let closing: Promise<void> | undefined;
  const closeInput = () =>
    (closing ??= (async () => {
      try {
        await theme?.drain();
      } finally {
        input.close();
        theme?.dispose();
      }
    })());
  const welcome = createSignInWelcome(
    stream,
    closeInput,
    theme?.colors,
    theme?.query,
    { footerRows, columns: stream.columns, rows: stream.rows, instructions }
  );
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>(resolve => {
      // Includes the first-frame delay, entrance, and auth-line reveal.
      timer = setTimeout(resolve, (3.8 + seconds) * 1000);
      input.once('SIGINT', () => {
        cancelled = true;
        process.exitCode = 130;
        resolve();
      });
    });
    if (!cancelled) {
      const closed = closeInput();
      if (!(await welcome.finish(receipt))) stream.write(receipt);
      await closed;
    }
  } finally {
    clearTimeout(timer);
    welcome.stop();
    await closeInput();
  }
}
