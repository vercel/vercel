import { Transform } from 'node:stream';
import type { WriteStream } from 'node:tty';
import type { ReadableTTY } from '@vercel-internals/types';

export interface WelcomeColors {
  foreground: number[];
  background: number[];
}

const prefixes = ['\x1b]10;', '\x1b]11;'];

/** Read-only color replies are consumed before auth's readline can echo them. */
export function createWelcomeThemeInput(
  input: ReadableTTY,
  output: WriteStream
) {
  const env = process.env;
  const directGhostty = env.TERM_PROGRAM === 'ghostty' && !env.FORCE_COLOR;
  const colorEnv = { ...env };
  if (colorEnv.NO_COLOR === '') delete colorEnv.NO_COLOR;
  const depth = directGhostty ? 24 : (output.getColorDepth?.(colorEnv) ?? 1);
  const known =
    ['ghostty', 'iTerm.app', 'Apple_Terminal', 'WezTerm', 'vscode'].includes(
      env.TERM_PROGRAM ?? ''
    ) || env.TERM === 'xterm-kitty';
  if (
    !known ||
    depth < 24 ||
    env.TMUX ||
    env.STY ||
    !input.isTTY ||
    input.isRaw ||
    input.listenerCount('data') ||
    input.listenerCount('readable') ||
    typeof input.setRawMode !== 'function'
  )
    return null;

  let pending = '';
  let colors: WelcomeColors | undefined;
  let foreground: number[] | undefined;
  let background: number[] | undefined;
  let requested = false;
  let accepting = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let releaseDrain = () => {};
  const drained = new Promise<void>(resolve => {
    releaseDrain = resolve;
  });
  const received = new Set<string>();
  const wasFlowing = input.readableFlowing;
  function reply(value: string) {
    const channel = /^\x1b\](10|11);/.exec(value)?.[1];
    if (channel) received.add(channel);
    if (received.size === 2) {
      clearTimeout(drainTimer);
      releaseDrain();
    }
    if (!accepting) return;
    const match =
      /^\x1b\](10|11);rgb:([\da-f]{1,4})\/([\da-f]{1,4})\/([\da-f]{1,4})$/i.exec(
        value
      );
    if (!match) return;
    const rgb = match
      .slice(2)
      .map(hex =>
        Math.round((parseInt(hex, 16) / (16 ** hex.length - 1)) * 255)
      );
    if (match[1] === '10') foreground = rgb;
    else background = rgb;
    if (foreground && background) {
      colors = { foreground, background };
      accepting = false;
      clearTimeout(timer);
    }
  }
  const filtered = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      // Latin-1 preserves arbitrary UTF-8 input bytes across chunk boundaries.
      pending += chunk.toString('latin1');
      let ordinary = '';
      while (pending) {
        if (requested && prefixes.some(prefix => pending.startsWith(prefix))) {
          const end = /\x07|\x1b\\/.exec(pending);
          // Ctrl+C must never be trapped inside a fragmented or invalid reply.
          const interrupt = pending.indexOf('\x03');
          if (interrupt >= 0 && (!end || interrupt < end.index)) {
            ordinary += '\x03';
            pending = pending.slice(interrupt + 1);
          } else if (end) {
            reply(pending.slice(0, end.index));
            pending = pending.slice(end.index + end[0].length);
          } else if (pending.length > 256) {
            pending = '';
          } else break;
        } else if (
          requested &&
          prefixes.some(prefix => prefix.startsWith(pending))
        ) {
          break;
        } else {
          ordinary += pending[0];
          pending = pending.slice(1);
        }
      }
      callback(null, Buffer.from(ordinary, 'latin1'));
    },
  });
  // Readline remains the sole raw-mode owner. It uses these TTY capabilities
  // on the filtered stream exactly as it would on the original input.
  const terminalInput = Object.assign(filtered, {
    isTTY: true,
    setRawMode: (mode: boolean) => input.setRawMode?.(mode),
  });
  Object.defineProperty(terminalInput, 'isRaw', { get: () => input.isRaw });
  input.pipe(terminalInput);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    accepting = false;
    clearTimeout(timer);
    clearTimeout(drainTimer);
    releaseDrain();
    input.unpipe(terminalInput);
    // Call after readline.close(), including cancellation and handled signals.
    if (input.isRaw) input.setRawMode?.(false);
    if (wasFlowing === true) input.resume();
    else input.pause();
    terminalInput.destroy();
  };
  return {
    input: terminalInput,
    colors: () => colors,
    // Keep auth's raw-mode owner alive for outstanding replies, including a
    // late response after the 250ms palette deadline. This never delays polls
    // or saving credentials; success drains alongside the cosmetic completion.
    drain: () => (requested ? drained : Promise.resolve()),
    query: () => {
      // Readline may be nonterminal when stdout is redirected, even though
      // auth's stdin/stderr are TTYs. Never query in canonical/echoing mode.
      if (requested || disposed || !input.isRaw) return;
      requested = accepting = true;
      timer = setTimeout(() => {
        accepting = false;
      }, 250);
      drainTimer = setTimeout(releaseDrain, 500);
      // No wait is added to OAuth polling. The first artwork frame is delayed
      // 300ms; unknown colors keep default ink. Late replies remain filtered.
      try {
        output.write('\x1b]10;?\x1b\\\x1b]11;?\x1b\\', () => {});
      } catch {
        accepting = false;
        clearTimeout(timer);
      }
    },
    dispose,
  };
}
