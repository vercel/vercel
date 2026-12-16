import ms from 'ms';
import hp from '../humanize-path';
import { getCommandName } from '../pkg-name';

type LoginRefreshFailure =
  | 'rate_limited'
  | 'server_error'
  | 'unreadable_login'
  | 'login_changed'
  | 'another_login';

/**
 * The login couldn't be refreshed, and the saved login must stay. Either the
 * server didn't say that the login is gone (`invalid_grant`): a rate limit, a
 * server error, or a response that can't be read says nothing about the
 * login, and a new login wouldn't help. Or another login is saved now. The
 * saved login is kept and the command stops.
 *
 * The message is CLI copy only: text from the server stays in `cause`.
 */
export class LoginRefreshError extends Error {
  /** `--json` reports this code in lower case as the `reason`. */
  readonly code: 'RATE_LIMITED' | 'LOGIN_REFRESH_FAILED';

  constructor(
    reason: LoginRefreshFailure,
    options: {
      cause?: unknown;
      /** The delay that the server asks for, for `rate_limited`. */
      retryAfterMs?: number;
      /** The file of the saved login, for `unreadable_login`. */
      file?: string;
    } = {}
  ) {
    super(loginRefreshMessage(reason, options), { cause: options.cause });
    this.code =
      reason === 'rate_limited' ? 'RATE_LIMITED' : 'LOGIN_REFRESH_FAILED';
  }
}

/** What to do after a rate limit, with the delay that the server asks for. */
function rateLimitRecovery(retryAfterMs: number | undefined): string {
  if (retryAfterMs === undefined) {
    return 'Wait a minute, then run the command again.';
  }
  if (retryAfterMs <= 0) {
    return 'Run the command again.';
  }
  const seconds = Math.ceil(retryAfterMs / 1000);
  return `Try again in ${ms(seconds * 1000, { long: true })}.`;
}

function loginRefreshMessage(
  reason: LoginRefreshFailure,
  options: { retryAfterMs?: number; file?: string }
): string {
  const failed = "Couldn't refresh your login.";
  const kept = 'Your login was kept.';
  const rerun = 'Run the command again.';
  switch (reason) {
    case 'rate_limited':
      return `${failed} Too many requests to the Vercel API. ${kept} ${rateLimitRecovery(options.retryAfterMs)}`;
    case 'unreadable_login': {
      const where = options.file ? ` in ${hp(options.file)}` : '';
      return `${failed} The saved login${where} can't be read. ${kept} ${rerun}`;
    }
    case 'login_changed':
      return `${failed} Another process changed the saved login. ${kept} ${rerun}`;
    case 'another_login':
      // The login of this run is gone, and the saved one can be another
      // account's. A new run starts with the saved login.
      return `${failed} Another login was saved while this command ran. Run the command again to use it.`;
    case 'server_error':
      // A request that the server always rejects doesn't pass on a second
      // run, so the message also gives the way to a new login.
      return `${failed} The Vercel API returned an error. ${kept} ${rerun} If it fails again, run ${getCommandName('login')}.`;
  }
}
