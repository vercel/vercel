import { performance } from 'node:perf_hooks';
import type { WriteStream } from 'node:tty';
import {
  waitingFrame,
  finishFrame,
  settledFrame,
  finishDuration,
  entrance,
  revealFrame,
} from '../login/welcome-renderer.js';
import type { StopSpinner } from './wait';
import { countRows, SPINNER } from './wait';
import type { WelcomeColors } from '../login/welcome-theme';
import chalk from 'chalk';

export interface SignInWelcomeLayout {
  footerRows: number;
  columns: number;
  rows: number;
  /** Reserved auth rows, revealed only after the header lands. */
  instructions?: string;
}

/** Theme-native ink: never query auth-owned input or assume a black background. */
export function encodeWelcomeFrame(
  time: number,
  width: number,
  colors?: WelcomeColors
): string {
  return encodeGrid(waitingFrame(time, width), width, colors);
}

function encodeGrid(
  grid: ReturnType<typeof waitingFrame>,
  width: number,
  colors?: WelcomeColors
): string {
  return grid
    .map((row, y) => {
      let result = '',
        previous = '';
      for (let x = 0; x < width; x++) {
        const [ch, n] = row[x];
        if (ch === ' ' || n === 0) {
          result += ' ';
          continue;
        }
        if (!colors && (ch === '0' || ch === '1')) {
          let h = Math.imul(x + 1, 0x45d9f3b) ^ Math.imul(y + 1, 0x27d4eb2d);
          h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
          if (((h ^ (h >>> 16)) >>> 0) / 4294967296 >= n / 96) {
            result += ' ';
            continue;
          }
        }
        const style = colors
          ? `\x1b[22;38;2;${colors.background.map((bg, i) => Math.round(bg + ((colors.foreground[i] - bg) * n) / 255)).join(';')}m`
          : n < 96
            ? '\x1b[2;39m'
            : '\x1b[22;39m';
        if (style !== previous) {
          result += style;
          previous = style;
        }
        result += ch;
      }
      return '\r\x1b[2K' + result.trimEnd() + '\x1b[0m\n';
    })
    .join('');
}

export function createSignInWelcome(
  stream: WriteStream,
  closeInputOnSignal?: () => void | Promise<void>,
  colors: () => WelcomeColors | undefined = () => undefined,
  onShown?: () => void,
  layout?: SignInWelcomeLayout
): {
  stop: StopSpinner;
  wasShown: () => boolean;
  finish: (receipt?: string, onReceiptShown?: () => void) => Promise<boolean>;
} {
  const columns = stream.columns,
    rows = stream.rows;
  const width = columns >= 61 ? 60 : 30;
  const footerRows = layout?.footerRows ?? 0;
  let ownedRows = 9 + footerRows;
  const skipFooter = footerRows ? `\x1b[${footerRows}B\r` : '';
  // Share the ordinary spinner's frames without another timer/output owner.
  let spinnerIndex = 0;
  const formatSpinnerFrame = () =>
    `${chalk.gray(SPINNER.frames[spinnerIndex])} ${chalk.gray('Waiting for authentication...')}`;
  let spinnerFrame = formatSpinnerFrame();
  let spinnerUpdated = 0;
  let shown = false,
    stopped = false,
    failed = false;
  let timer: ReturnType<typeof setTimeout>;
  let start = 0;
  let finishStart: number | undefined;
  let finishFrom = 0;
  let keepFinal = false;
  let finishPromise: Promise<boolean> | undefined;
  let resolveFinish: ((shown: boolean) => void) | undefined;
  let receipt: string | undefined;
  let receiptRows = 0;
  let receiptPrinted = false;
  let receiptQueued = false;
  let onReceiptShown: (() => void) | undefined;
  let authComplete = false;
  let instructionsReady = false;
  let instructionsVisible = false;
  let skipCompletion = false;
  let finishDeadline: ReturnType<typeof setTimeout> | undefined;
  let pendingWrites = 0;
  let release: ReturnType<typeof setImmediate> | undefined;
  function releaseErrorsWhenIdle() {
    if (!stopped || pendingWrites || release) return;
    // Writable emits error after the write callback. Keep ownership through
    // that turn, including a delayed frame failure after stop() was called.
    release = setImmediate(() => {
      release = undefined;
      if (stopped && !pendingWrites) stream.removeListener('error', errored);
    });
  }
  function writePacket(packet: string, next?: () => void) {
    pendingWrites++;
    try {
      stream.write(packet, error => {
        pendingWrites--;
        if (error) errored();
        else next?.();
        releaseErrorsWhenIdle();
      });
    } catch {
      pendingWrites--;
      errored();
      releaseErrorsWhenIdle();
    }
  }
  const stop = (() => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    clearTimeout(finishDeadline);
    stream.removeListener('resize', resized);
    process.removeListener('exit', exiting);
    process.removeListener('SIGINT', finishInterrupted);
    for (const [signal, handler] of signals)
      process.removeListener(signal, handler);
    const showInstructions =
      !authComplete && layout?.instructions && !instructionsVisible;
    // After reflow the owned rows no longer have a reliable cursor origin.
    if (
      shown &&
      !keepFinal &&
      !receiptQueued &&
      !failed &&
      stream.columns === columns &&
      stream.rows === rows
    ) {
      writePacket(
        layout
          ? `\x1b[${ownedRows}A` +
              '\r\x1b[2K\n'.repeat(8) +
              (showInstructions
                ? layout.instructions
                : authComplete
                  ? '\r\x1b[2K\n'.repeat(footerRows)
                  : skipFooter) +
              '\r\x1b[2K\x1b[0m'
          : '\x1b[9A' + '\r\x1b[2K\n'.repeat(9) + '\x1b[9A\r\x1b[0m'
      );
    }
    if (
      showInstructions &&
      !failed &&
      (!shown || stream.columns !== columns || stream.rows !== rows)
    ) {
      writePacket('\n' + layout.instructions);
    }
    releaseErrorsWhenIdle();
    resolveFinish?.(receiptQueued);
  }) as StopSpinner;
  stop.text = 'Waiting for authentication...';
  const resized = () => {
    if (stopped) return;
    stop();
    // Reflow invalidates the cursor origin. Leave a readable static status
    // instead of moving upward or restarting the animation.
    if (!authComplete && !failed)
      writePacket('\nWaiting for authentication...\n');
  };
  const errored = () => {
    failed = true;
    stop();
  };
  const exiting = () => stop();
  const signals = (['SIGTERM', 'SIGHUP'] as const).map(
    signal =>
      [
        signal,
        async () => {
          stop();
          // Auth owns readline/raw mode; ask that owner to release it before
          // re-delivering the signal, rather than modifying stdin here.
          try {
            await closeInputOnSignal?.();
          } catch {
            // Cosmetic input cleanup must not swallow signal termination.
          }
          process.kill(process.pid, signal);
        },
      ] as const
  );
  const finishInterrupted = async () => {
    stop();
    try {
      await closeInputOnSignal?.();
    } catch {
      // Preserve signal termination even if the terminal has already closed.
    }
    process.kill(process.pid, 'SIGINT');
  };
  const finish = (text?: string, onShown?: () => void) => {
    authComplete = true;
    if (finishPromise) return finishPromise;
    if (stopped || !shown) {
      stop();
      return Promise.resolve(false);
    }
    onReceiptShown = onShown;
    receipt =
      text === undefined ? undefined : text.endsWith('\n') ? text : text + '\n';
    receiptRows =
      receipt === undefined ? 0 : countRows(receipt.slice(0, -1), columns);
    // Never redraw above text that may have scrolled the banner out of view.
    skipCompletion = receipt !== undefined && 9 + receiptRows >= rows;
    finishPromise = new Promise<boolean>(resolve => {
      resolveFinish = resolve;
    });
    finishStart = performance.now();
    finishFrom = (finishStart - start) / 1000;
    clearTimeout(timer);
    // The auth caller has already closed readline and saved credentials.
    process.once('SIGINT', finishInterrupted);
    finishDeadline = setTimeout(stop, finishDuration * 1000 + 250);
    if (!pendingWrites) tick();
    return finishPromise;
  };
  function ink(text: string, opacity: number, quiet = false): string {
    if (opacity <= 0) return '';
    if (opacity >= 1 && !quiet) return text;
    const theme = colors();
    if (theme) {
      const amount = opacity * (quiet ? 0.53 : 1);
      const rgb = theme.background.map((bg, i) =>
        Math.round(bg + (theme.foreground[i] - bg) * amount)
      );
      return `\x1b[22;38;2;${rgb.join(';')}m${text.replace(/\x1b\[[0-9;]*m/g, '')}\x1b[0m`;
    }
    // A native terminal has no alpha: wait until readable, then dim, then normal.
    if (opacity < 0.5) return '';
    return `${opacity < 1 || quiet ? '\x1b[2m' : ''}${text}\x1b[0m`;
  }
  const tick = () => {
    if (stopped) return;
    if (stream.columns !== columns || stream.rows !== rows) {
      resized();
      return;
    }
    const first = !shown;
    if (first) {
      start = performance.now();
      shown = true;
    }
    const time = (performance.now() - start) / 1000;
    const progress =
      finishStart === undefined
        ? 0
        : Math.min(
            1,
            (performance.now() - finishStart) / (finishDuration * 1000)
          );
    const complete =
      finishStart !== undefined && (progress >= 1 || skipCompletion);
    try {
      if (first) onShown?.();
      const grid =
        finishStart === undefined
          ? waitingFrame(time, width)
          : complete
            ? settledFrame(width)
            : finishFrame(finishFrom, progress, width);
      if (time - spinnerUpdated >= SPINNER.interval / 1000) {
        spinnerIndex = (spinnerIndex + 1) % SPINNER.frames.length;
        spinnerFrame = formatSpinnerFrame();
        spinnerUpdated = time;
      }
      const reveal = layout?.instructions
        ? revealFrame(time - entrance)
        : { visit: 1, status: 1, spinner: true, ready: true };
      let packet =
        (first
          ? '\n'.repeat(layout?.instructions ? ownedRows + 1 : layout ? 1 : 9)
          : '') +
        `\x1b[${ownedRows}A` +
        encodeGrid(grid, width, colors());
      const printingReceipt = receipt !== undefined && !receiptPrinted;
      let showingInstructions = false;
      if (receipt !== undefined) {
        if (printingReceipt) {
          // Remove the obsolete Visit URL and spinner before the one login receipt.
          packet +=
            '\r\x1b[2K\n'.repeat(footerRows + 1) +
            `\x1b[${footerRows + 1}A\r` +
            receipt;
          ownedRows = 8 + receiptRows;
        } else {
          packet += `\x1b[${receiptRows}B\r`;
        }
      } else {
        if (layout?.instructions && !instructionsReady) {
          const auth = ink(
            layout.instructions.replace(/\n$/, ''),
            reveal.visit
          );
          // Blank rows preserve the origin while the Visit line is invisible.
          packet += auth ? auth + '\n' : '\n'.repeat(footerRows);
          showingInstructions = reveal.visit === 1;
          instructionsReady = reveal.ready;
        } else packet += skipFooter;
        const status =
          finishStart !== undefined
            ? 'Signed in.'
            : reveal.spinner
              ? spinnerFrame
              : '  Waiting for authentication...';
        packet += `\r\x1b[2K${ink(status, reveal.status, finishStart === undefined)}\n`;
      }
      // A queued receipt owns its rows even while its write callback is pending.
      // Never erase or reprint it after timeout/resize; only acknowledge display
      // (and consume first-use history) when the write actually completes.
      if (printingReceipt) receiptQueued = true;
      writePacket(packet, () => {
        if (showingInstructions) instructionsVisible = true;
        if (printingReceipt) {
          receiptPrinted = true;
          try {
            onReceiptShown?.();
          } catch {
            // History bookkeeping must not fail an already-saved login.
          }
        }
        // A late successful write still acknowledges the receipt, but must
        // never restart motion after a timeout, resize, or other output.
        if (stopped) return;
        if (complete) {
          keepFinal = true;
          stop();
          return;
        }
        timer = setTimeout(tick, 1000 / 30);
      });
    } catch {
      errored();
    }
  };
  stream.on('resize', resized);
  stream.on('error', errored);
  process.on('exit', exiting);
  for (const [signal, handler] of signals) process.on(signal, handler);
  timer = setTimeout(tick, 300);
  return { stop, wasShown: () => shown, finish };
}
