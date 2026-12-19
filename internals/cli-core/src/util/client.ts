import { AsyncLocalStorage } from 'node:async_hooks';
import ciInfo from 'ci-info';
import { bold, gray, red, yellow, bgRed, white } from 'chalk';
import type checkbox from '@inquirer/checkbox';
import type expand from '@inquirer/expand';
import type input from '@inquirer/input';
import type password from '@inquirer/password';
import type search from '@inquirer/search';
import type select from '@inquirer/select';
import { join, resolve } from 'node:path';
import { EventEmitter } from 'events';
import { URL } from 'url';
import type { VercelConfig } from '@vercel/client';
import type { DpopPrivateKey } from '@vercel/cli-config';
import {
  getGlobalPathConfig as getSharedGlobalPathConfig,
  readConfigFile as readSharedConfigFile,
  writeConfigFile as writeSharedConfigFile,
} from '@vercel/cli-config';
import retry, {
  type RetryFunction,
  type Options as RetryOptions,
} from 'async-retry';
import fetch, { type BodyInit, type RequestInit, type Response } from './fetch';
import pkg from './pkg';
import ua from './ua';
import responseError from './response-error';
import printIndications from './print-indications';
import type { SAMLError } from './login/types';
import type { AccessToken } from './oauth';
import {
  getSavedLoginFilePath,
  getSavedLoginLockPath,
  persistAuthConfig,
  readSavedLogin,
  type SavedLogin,
  setDpopLoginMark,
  usesServerAskedDpopLogin,
  writeToConfigFile,
} from './config/files';
import { getInvocationCwd } from './config/global-path';
import type { TelemetryEventStore } from './telemetry';
import type { Span } from '@vercel/build-utils';
import {
  createTraceContext,
  requestTraceAttributes,
  startTrace,
  traceOperation,
  traceResponseBody,
  type TraceContext,
} from './telemetry/trace-context';
import type {
  AuthConfig,
  GlobalConfig,
  JSONObject,
  Team,
  Stdio,
  ReadableTTY,
  PaginationOptions,
  User,
} from '@vercel-internals/types';
import { APIError, parseRetryAfterHeaderAsMillis } from './errors-ts';
import { isInvalidTokenApiError } from './error-recovery';
import { normalizeError } from '@vercel/error-utils';
import { warnRetryAfterWait } from './rate-limit-retry';
import sleep from './sleep';
import type * as tty from 'tty';
import type { z } from 'zod';
import output from '../output-manager';
import { parseArguments } from './get-args';
import {
  isOAuthError,
  type OAuthError,
  processTokenResponse,
  refreshTokenRequest,
} from './oauth';
import { LoginRefreshError } from './login/refresh-error';
import { withLoginRefreshLock } from './login/refresh-lock';
import { introspectTokenUserId } from './introspect-token';
import {
  createDpopProof,
  deleteDpopKey,
  DpopKeyUnavailableError,
  dpopLoginCommand,
  DpopRefreshError,
  isSameDpopKey,
  rememberDpopResponse,
  rememberUnansweredDpopChallenge,
  shouldResendDpopRequest,
} from './dpop';
import {
  PromptBackError,
  PromptCanceledError,
} from './input/prompt-cancellation';
import {
  argvHasYes,
  argvRequestsNonInteractive,
} from './agent/resolve-non-interactive';
import { wantsMachineReadableOutput } from './output-format';

/**
 * `config.currentTeam` while an agent run has no team yet. It's empty, so code
 * that checks for a team treats it as none, and `fetch` and `getScope` call
 * `chooseTeam` before sending a request.
 */
export const TEAM_NOT_CHOSEN = '';

const DOMAINS_API_PATH = /^\/v\d+\/(?:domains|registrar)(?:\/|$)/;

/** API requests traced per run, one span each. */
const MAX_TRACED_REQUESTS = 200;

/** Hosts besides the API origin that authenticate with the user's CLI credential. */
const AUTH_HOSTS = new Set([
  'api.vercel.com',
  'vercel.com',
  'www.vercel.com',
  'vercel-schedules.com',
]);

/**
 * Refresh requests for one expired login. More than one is necessary only
 * when another process saves a new login between two of them.
 */
const MAX_LOGIN_REFRESH_ATTEMPTS = 3;

const SAVED_LOGIN_READ_RETRY_MS = 50;

/**
 * Requests for one refresh token when the answer can be lost. The second one
 * must arrive inside the grace period of the server, which is 30 seconds.
 */
const MAX_REFRESH_REQUESTS = 2;
const REFRESH_RETRY_DELAY_MS = 250;

/** Reads of the saved login while another process saves new ones. */
const MAX_SAVED_LOGIN_READS = 3;

/**
 * The login that this process holds after it read the saved one. `unidentified`:
 * the login here is gone, and nothing shows that the saved one is this user's.
 */
type LoginInUse = 'saved' | 'own' | 'unreadable' | 'unidentified';

/** A login that the server says is gone, and that no process replaced. */
type RefusedLogin = {
  error: OAuthError;
  dpopKey: DpopPrivateKey | undefined;
};

function isSameLogin(a: AuthConfig, b: AuthConfig): boolean {
  return a.token === b.token && a.refreshToken === b.refreshToken;
}

/**
 * Whether `login` was issued after `other`, which is expired. Each refresh
 * and each login moves `expiresAt` forward.
 */
function isNewerLogin(login: AuthConfig, other: AuthConfig): boolean {
  return (
    isValidAccessToken(login) || (login.expiresAt ?? 0) > (other.expiresAt ?? 0)
  );
}

export const isSAMLError = (v: any): v is SAMLError => {
  return Boolean(v && v.saml);
};

const samlReauthErrors = new WeakSet<Error>();

export function isSamlReauthError(err: unknown): err is Error {
  return err instanceof Error && samlReauthErrors.has(err);
}

type ParsedArgsCache = {
  args: string[];
  flags: Record<string, string | boolean | undefined>;
};

type CancelablePrompt<T> = Promise<T> & {
  cancel?: () => void;
};

export interface FetchOptions extends Omit<RequestInit, 'body'> {
  body?: BodyInit | JSONObject;
  json?: boolean;
  retry?: RetryOptions;
  useCurrentTeam?: boolean;
  /**
   * The endpoint works without a team (public data). A run that ignores the
   * saved team and hasn't chosen one sends it without a team instead of
   * stopping to choose; otherwise the current team is sent as usual.
   */
  teamOptional?: boolean;
  accountId?: string;
  /** Omit query values from debug timing output for requests with sensitive metadata. */
  redactQuery?: boolean;
  /** Hide secret-bearing request paths, including Connect result verifiers. */
  redactUrl?: boolean;
  /** When true, 429 responses are returned immediately instead of waiting for Retry-After and retrying */
  bailOn429?: boolean;
  /**
   * At most this many retries after a 504, within `retry.retries`. A request
   * that times out once at the gateway usually times out again. The final
   * error records the retries made as `retries`.
   */
  gatewayTimeoutRetries?: number;
  /** Skip automatic SAML re-authentication on 403 SAML responses. */
  skipSamlReauth?: boolean;
}

/** Default automatic retry count for transient and rate-limited requests. */
const DEFAULT_RETRIES = 3;

export interface ClientOptions extends Stdio {
  argv: string[];
  apiUrl: string;
  authConfig: AuthConfig;
  config: GlobalConfig;
  localConfig?: VercelConfig;
  localConfigPath?: string;
  telemetryEventStore: TelemetryEventStore;
  /** Whether the CLI is being run by an AI agent */
  isAgent?: boolean;
  /** Name of the agent running the CLI (e.g., 'claude', 'cursor') */
  agentName?: string;
  /** Run without interactive prompts; true when --non-interactive or when agent is detected */
  nonInteractive?: boolean;
  /** Fail immediately instead of waiting to retry rate-limited requests (--no-retry flag) */
  noRetry?: boolean;
  /** Dangerously skip all permission prompts (--dangerously-skip-permissions flag) */
  dangerouslySkipPermissions?: boolean;
}

export const isJSONObject = (v: any): v is JSONObject => {
  return v && typeof v == 'object' && v.constructor === Object;
};

export function isValidAccessToken(authConfig: AuthConfig): boolean {
  if (!authConfig.token) return false;

  // When `--token` is passed to a command, `expiresAt` will be missing.
  // We assume the token is valid in this case and handle errors further down.
  if (typeof authConfig.expiresAt !== 'number') return true;

  const nowInSeconds = Math.floor(Date.now() / 1000);
  return authConfig.expiresAt >= nowInSeconds;
}

export function hasRefreshToken(
  authConfig: AuthConfig
): authConfig is AuthConfig & { refreshToken: string } {
  return 'refreshToken' in authConfig;
}

// A stream body is read by the first send, so only other bodies can be sent
// again.
function canResend(body: unknown): boolean {
  return (
    body === undefined ||
    body === null ||
    typeof body === 'string' ||
    body instanceof Uint8Array ||
    body instanceof URLSearchParams
  );
}

export default class Client extends EventEmitter implements Stdio {
  private _argv: string[] = [];
  /** Config paths are resolved before the entry point applies --cwd. */
  readonly invocationCwd = process.cwd();
  apiUrl: string;
  authConfig: AuthConfig;
  stdin: ReadableTTY;
  stdout: tty.WriteStream;
  stderr: tty.WriteStream;
  config: GlobalConfig;
  localConfig?: VercelConfig;
  localConfigPath?: string;
  requestIdCounter: number;
  input;
  telemetryEventStore: TelemetryEventStore;
  /** Whether the CLI is being run by an AI agent */
  isAgent: boolean;
  /** Name of the agent running the CLI */
  agentName?: string;
  /** Run without interactive prompts; true when --non-interactive or when agent is detected */
  nonInteractive: boolean;
  /** Fail immediately instead of waiting to retry rate-limited requests (--no-retry flag) */
  noRetry: boolean;
  /**
   * Set when a command runs with `--json` (`startJsonOutput()`): stdout holds
   * only the result document, and error documents go to stderr.
   */
  jsonMode?: { errorWritten: boolean };
  /**
   * The directory a `Directory` row already showed this run (bare `vercel`'s
   * question), so link setup doesn't print the same row again.
   */
  shownDirectory?: string;
  /**
   * The team saved in the global config for the human (`vc switch`, login).
   * Every config write saves this team rather than `config.currentTeam`, so
   * the team a run uses (`--scope`, a linked project) never replaces it.
   * Commands that change the saved team on purpose update it first.
   */
  savedTeam: string | undefined;
  /**
   * Whether this run ignores the team saved for the human: an agent that
   * can't prompt. An agent attached to a terminal may have a human answering,
   * so it keeps the saved team like any interactive run. Decided once at
   * startup, so a command that turns off prompts mid-run (`project token`)
   * can't change which team the run uses.
   */
  ignoresSavedTeam: boolean;
  /**
   * Finds the repository from the filesystem only (`findRepoRoot`), so no Git
   * process starts in a directory that the run can't trust. `doctor` sets it.
   */
  filesystemOnlyRepoDiscovery?: boolean;
  /** A team choice in flight, shared by requests that start meanwhile. */
  private teamChoice?: Promise<void>;
  /** DPoP keys of logins this run replaced or removed, not yet saved. */
  private retiredDpopKeys: DpopPrivateKey[] = [];
  /** A refresh of the login in flight, shared by requests that start meanwhile. */
  private loginRefresh?: Promise<void>;
  /** Active SAML re-authentications keyed by target team ID ('' for personal scope). */
  private reauthByScope = new Map<string, Promise<void>>();
  /** Serializes distinct-team re-authentications so browser and spinner flows do not overlap. */
  private reauthQueue: Promise<void> = Promise.resolve();
  /** Dangerously skip all permission prompts (--dangerously-skip-permissions flag) */
  dangerouslySkipPermissions: boolean;
  /** Root trace span for CLI diagnostics */
  rootSpan?: Span;
  private readonly traceStorage = new AsyncLocalStorage<
    TraceContext | undefined
  >();
  private invocationTrace?: TraceContext;

  getTraceContext(): TraceContext | undefined {
    if (!this.telemetryEventStore.enabled || !this.rootSpan) return;
    const active = this.traceStorage.getStore();
    if (active) return active;
    if (this.invocationTrace?.span !== this.rootSpan)
      this.invocationTrace = createTraceContext(this.rootSpan);
    return this.invocationTrace;
  }

  withTrace<T>(
    name: string,
    operation: (trace?: TraceContext) => T | Promise<T>,
    attrs?: Record<string, string | undefined>
  ): Promise<T> {
    return traceOperation(
      this.getTraceContext(),
      name,
      // Without a trace (telemetry off or the span budget spent), keep the
      // current context and avoid AsyncLocalStorage overhead.
      trace =>
        trace
          ? this.traceStorage.run(trace, () => operation(trace))
          : operation(trace),
      attrs
    );
  }

  private tracedRequests = 0;
  /** Path to write CLI trace diagnostics. Only set by `vc build`; other commands do not write traces. */
  traceDiagnosticsPath?: string;
  /** Track if we've already logged the token source debug message */
  private _loggedTokenSource: boolean = false;
  private _parsedArgsCache?: ParsedArgsCache;
  private escapePromptCancellationDepth = 0;
  private promptBackNavigationDepth = 0;
  /** Request-scoped identity caches used to avoid repeated scope lookups. */
  user?: User;
  userPromise?: Promise<User>;
  teams?: Team[];
  teamsPromise?: Promise<Team[]>;
  /** The introspection of `token`, shared by every check during this run. */
  tokenIntrospection?: { token: string; promise: Promise<AccessToken> };
  /** Serializes mid-command saved-login reloads across concurrent requests. */
  private savedLoginReload?: Promise<LoginInUse>;

  constructor(opts: ClientOptions) {
    super();
    this.setArgv(opts.argv);
    this.apiUrl = opts.apiUrl;
    this.authConfig = opts.authConfig;
    this.stdin = opts.stdin;
    this.stdout = opts.stdout;
    this.stderr = opts.stderr;
    this.config = opts.config;
    this.savedTeam = opts.config.currentTeam;
    this.localConfig = opts.localConfig;
    this.localConfigPath = opts.localConfigPath;
    this.requestIdCounter = 1;
    this.telemetryEventStore = opts.telemetryEventStore;
    this.isAgent = opts.isAgent ?? false;
    this.agentName = opts.agentName;
    this.nonInteractive = opts.nonInteractive ?? this.isAgent;
    this.noRetry = opts.noRetry ?? false;
    this.ignoresSavedTeam = this.isAgent && this.nonInteractive;
    this.dangerouslySkipPermissions = opts.dangerouslySkipPermissions ?? false;

    const theme = {
      prefix: gray('?'),
      style: { answer: gray },
    };
    this.input = {
      text: async (opts: Parameters<typeof input>[0]) => {
        const { default: input } = await import('@inquirer/input');
        return this.runPrompt(
          input({ theme, ...opts }, { input: this.stdin, output: this.stderr })
        );
      },
      password: async (opts: Parameters<typeof password>[0]) => {
        const { default: password } = await import('@inquirer/password');
        return this.runPrompt(
          password(
            { theme, ...opts },
            { input: this.stdin, output: this.stderr }
          )
        );
      },
      checkbox: async <T>(opts: Parameters<typeof checkbox<T>>[0]) => {
        const { default: checkbox } = await import('@inquirer/checkbox');
        return this.runPrompt(
          checkbox<T>(
            { theme, ...opts },
            { input: this.stdin, output: this.stderr }
          )
        );
      },
      expand: async (opts: Parameters<typeof expand>[0]) => {
        const { default: expand } = await import('@inquirer/expand');
        return this.runPrompt(
          expand({ theme, ...opts }, { input: this.stdin, output: this.stderr })
        );
      },
      confirm: async (
        message: string,
        default_value: boolean,
        opts?: { signal?: AbortSignal }
      ) => {
        const { default: confirm } = await import('@inquirer/confirm');
        const prompt = confirm(
          { theme, message, default: default_value },
          { input: this.stdin, output: this.stderr }
        );
        // This `@inquirer/core` version takes no `signal`, so cancel instead.
        const signal = opts?.signal;
        const cancel = () => prompt.cancel();
        if (signal?.aborted) cancel();
        signal?.addEventListener('abort', cancel, { once: true });
        return this.runPrompt(prompt).finally(() =>
          signal?.removeEventListener('abort', cancel)
        );
      },
      select: async <T>(opts: Parameters<typeof select<T>>[0]) => {
        const { default: select } = await import('@inquirer/select');
        return this.runPrompt(
          select<T>(
            { theme, ...opts },
            { input: this.stdin, output: this.stderr }
          )
        );
      },
      search: async <T>(opts: Parameters<typeof search<T>>[0]) => {
        const { default: search } = await import('@inquirer/search');
        return this.runPrompt(
          search<T>(
            { theme, ...opts },
            { input: this.stdin, output: this.stderr }
          )
        );
      },
    };
  }

  async withEscapePromptCancellation<T>(run: () => Promise<T>): Promise<T> {
    this.escapePromptCancellationDepth++;
    try {
      return await run();
    } finally {
      this.escapePromptCancellationDepth--;
    }
  }

  async withPromptBackNavigation<T>(run: () => Promise<T>): Promise<T> {
    this.promptBackNavigationDepth++;
    try {
      return await run();
    } finally {
      this.promptBackNavigationDepth--;
    }
  }

  private runPrompt<T>(prompt: CancelablePrompt<T>): Promise<T> {
    const escapeCancellationEnabled = this.escapePromptCancellationDepth > 0;
    const backNavigationEnabled = this.promptBackNavigationDepth > 0;

    if (
      (!escapeCancellationEnabled && !backNavigationEnabled) ||
      !this.stdin.isTTY ||
      !prompt.cancel
    ) {
      return prompt;
    }

    let cancellation: 'escape' | 'back' | undefined;
    const onKeypress = (
      _input: string | undefined,
      key: { name?: string } | undefined
    ) => {
      if (
        key?.name === 'escape' &&
        escapeCancellationEnabled &&
        !cancellation
      ) {
        cancellation = 'escape';
        prompt.cancel?.();
      } else if (key?.name === 'up' && backNavigationEnabled && !cancellation) {
        cancellation = 'back';
        prompt.cancel?.();
      }
    };

    this.stdin.on('keypress', onKeypress);

    return prompt
      .catch(error => {
        if (cancellation === 'escape') {
          throw new PromptCanceledError();
        }
        if (cancellation === 'back') {
          throw new PromptBackError();
        }
        throw error;
      })
      .finally(() => {
        this.stdin.off('keypress', onKeypress);
      });
  }

  get argv(): string[] {
    return this._argv;
  }

  setArgv(argv: string[]): void;
  setArgv(...argv: string[]): void;
  setArgv(argvOrFirst: string[] | string, ...rest: string[]) {
    const argv = Array.isArray(argvOrFirst)
      ? argvOrFirst
      : [argvOrFirst, ...rest];

    this._argv = argv;
    this._parsedArgsCache = undefined;
  }

  private getParsedArgs(): ParsedArgsCache {
    if (!this._parsedArgsCache) {
      this._parsedArgsCache = parseArguments(
        this.argv.slice(2),
        {},
        {
          permissive: true,
        }
      ) as ParsedArgsCache;
    }

    return this._parsedArgsCache;
  }

  retry<T>(
    fn: RetryFunction<T>,
    { retries = DEFAULT_RETRIES, maxTimeout = Infinity } = {}
  ) {
    return retry(fn, {
      retries,
      maxTimeout,
      onRetry: this._onRetry,
    });
  }

  /**
   * Refresh an expired access token, recovering the saved login interactively
   * when possible. Unrecoverable token responses clear the saved credentials;
   * transport and persistence errors propagate to the caller.
   *
   * Call before copying the token into clients that do not use `fetch()`.
   */
  async ensureAuthorized(): Promise<void> {
    const { authConfig } = this;

    // If we have a valid access token, do nothing
    if (isValidAccessToken(authConfig)) {
      if (!this._loggedTokenSource) {
        if (authConfig.tokenSource === 'flag') {
          output.debug(
            'Using token from the `--token` option, skipping token refresh.'
          );
        } else if (authConfig.tokenSource === 'env') {
          output.debug(
            'Using token from VERCEL_TOKEN environment variable, skipping token refresh.'
          );
        } else {
          output.debug('Valid access token, skipping token refresh.');
        }
        this._loggedTokenSource = true;
      }
      return;
    }

    // A refresh token works one time. Requests that start while a refresh is
    // in flight wait for it, because the server refuses a second use.
    this.loginRefresh ??= this.refreshLogin().finally(() => {
      this.loginRefresh = undefined;
    });
    return this.loginRefresh;
  }

  private async refreshLogin(): Promise<void> {
    const { token, refreshToken, skipWrite, tokenSource } = this.authConfig;

    // A run without a login has nothing to refresh, and no login of its own
    // to remove. A login that another process saved meanwhile stays.
    if (!token && !refreshToken) {
      output.debug('No login found, skipping token refresh.');
      return;
    }

    // A token from `--token` or `VERCEL_TOKEN`, or one that isn't saved, has
    // no saved login that other processes share.
    const sharesSavedLogin = !skipWrite && !tokenSource;

    const refused = sharesSavedLogin
      ? await withLoginRefreshLock(getSavedLoginLockPath(this.authConfig), () =>
          this.refreshExpiredLogin(true)
        )
      : await this.refreshExpiredLogin(false);
    if (!refused) {
      return;
    }

    // CLI versions before 56.4.1 could persist a rotated access token without
    // its matching refresh token after step-up authentication. Once that
    // access token expires, recover the interactive stored session here so
    // commands such as `vercel link` do not fail before their first API call.
    // The lock isn't held while a person logs in.
    output.debug(
      `Stored session refresh failed: ${refused.error.cause.message}`
    );
    output.log("Couldn't refresh the saved login. Starting a new login.");
    const { performDeviceCodeFlow } = await import('../commands/login/future');
    // On a machine with the mark, the next run reads the DPoP login, so the
    // new login can be a DPoP login again.
    const recoveredTokens = await (usesServerAskedDpopLogin(this.config)
      ? performDeviceCodeFlow(this, { acceptDpopOffer: true })
      : performDeviceCodeFlow(this));
    if (recoveredTokens) {
      this.updateAuthConfig({
        token: recoveredTokens.access_token,
        userId: undefined,
        expiresAt: Math.floor(Date.now() / 1000) + recoveredTokens.expires_in,
        refreshToken: recoveredTokens.refresh_token,
        dpop: recoveredTokens.dpop,
      });
      const { saveLoginOverLegacyLogin } = await import(
        './login/revoke-superseded-session'
      );
      await saveLoginOverLegacyLogin(this);
      if (recoveredTokens.dpop && usesServerAskedDpopLogin(this.config)) {
        const { keepLegacyLoginOfSameUserOnly } = await import(
          './login/revoke-legacy-auth'
        );
        await keepLegacyLoginOfSameUserOnly(this);
      }
      return;
    }

    if (!this.sharesSavedLogin(sharesSavedLogin)) {
      this.removeRefusedLogin(refused.dpopKey);
      return;
    }
    // The person had time to log in from another terminal. Keep that login.
    await withLoginRefreshLock(
      getSavedLoginLockPath(this.authConfig),
      async () => {
        const login = await this.useSavedLogin('refused');
        if (login === 'unreadable') {
          throw this.unreadableLoginError();
        }
        if (login === 'unidentified') {
          throw new LoginRefreshError('another_login');
        }
        if (login === 'own') {
          this.removeRefusedLogin(refused.dpopKey);
          return;
        }
        if (isValidAccessToken(this.authConfig)) {
          return;
        }
        // The saved login is expired too. A second refusal removes it.
        const refusedAgain = await this.refreshExpiredLogin(true);
        if (refusedAgain) {
          this.removeRefusedLogin(refusedAgain.dpopKey);
        }
      }
    );
  }

  /**
   * Refresh the expired login. When other processes share the saved login,
   * this process reads it again first, and again after a refusal: one of them
   * can have refreshed it, and then the refresh token here no longer works.
   *
   * Returns the refusal when the login is gone and a person can log in again
   * in this terminal. In every other case the login is refreshed, replaced by
   * the saved one, or removed, or an error says why it's kept.
   */
  private async refreshExpiredLogin(
    sharesSavedLogin: boolean
  ): Promise<RefusedLogin | undefined> {
    // `refused`: the login here is gone. The server refused its refresh
    // token, or it has none.
    let own: 'expired' | 'refused' = 'expired';
    let refused: RefusedLogin | undefined;

    for (let attempt = 1; ; attempt++) {
      if (this.sharesSavedLogin(sharesSavedLogin)) {
        if (!hasRefreshToken(this.authConfig)) {
          own = 'refused';
        }
        const login = await this.useSavedLogin(own);
        // A refresh uses up the refresh token. If the saved login can't be
        // read, the new tokens can't be saved over it, and the next run
        // would start with a token that no longer works.
        if (login === 'unreadable') {
          throw this.unreadableLoginError(refused?.error);
        }
        if (login === 'unidentified') {
          throw new LoginRefreshError('another_login', {
            cause: refused?.error,
          });
        }
        if (login === 'saved') {
          if (isValidAccessToken(this.authConfig)) {
            output.debug(
              'Another process refreshed the saved login, skipping token refresh.'
            );
            return;
          }
          own = 'expired';
          refused = undefined;
        }
      }

      const { authConfig } = this;

      if (refused) {
        if (
          !authConfig.tokenSource &&
          !ciInfo.isCI &&
          this.stdin.isTTY === true &&
          !this.nonInteractive &&
          !argvRequestsNonInteractive(this.argv) &&
          !argvHasYes(this.argv) &&
          !wantsMachineReadableOutput(undefined, this.argv)
        ) {
          return refused;
        }
        this.removeRefusedLogin(refused.dpopKey);
        return;
      }

      // If we don't have a refresh token, empty the auth config
      // to force the user to re-authenticate
      if (!hasRefreshToken(authConfig)) {
        output.debug('No refresh token found, emptying auth config.');
        this.emptyAuthConfig();
        this.persistAuthConfig();
        return;
      }

      // The saved login changed before each attempt. Stop, and keep it.
      if (attempt > MAX_LOGIN_REFRESH_ATTEMPTS) {
        throw new LoginRefreshError('login_changed');
      }

      const dpopKey = authConfig.dpop?.key;
      const { response: tokenResponse, result } =
        await this.requestRefreshedTokens(authConfig.refreshToken, dpopKey);
      const [tokensError, tokens] = result;

      if (!tokensError) {
        // A run saves its login only while the saved login is its own. A
        // login that another process saved stays, and a logout stays a logout.
        if (
          this.sharesSavedLogin(sharesSavedLogin) &&
          !(await this.canSaveRefreshedLogin(authConfig, tokens.access_token))
        ) {
          this.stopSavingLogin();
        }

        // Token refresh does not change the authenticated user, so the cached
        // userId is intentionally preserved here.
        this.updateAuthConfig({
          token: tokens.access_token,
          expiresAt: Math.floor(Date.now() / 1000) + tokens.expires_in,
        });

        if (tokens.refresh_token) {
          this.updateAuthConfig({ refreshToken: tokens.refresh_token });
        }

        // Only the login is saved. A refresh doesn't change the team in the
        // global config, and another process can have changed it.
        this.persistAuthConfig();

        output.debug('Tokens refreshed successfully.');
        return;
      }

      const loginIsGone =
        isOAuthError(tokensError) && tokensError.code === 'invalid_grant';
      output.debug(
        `Login refresh failed: HTTP ${tokenResponse.status}, ${
          isOAuthError(tokensError)
            ? tokensError.cause.message
            : tokensError.message
        }, request ${tokenResponse.headers.get('x-vercel-id') ?? 'unknown'}`
      );

      // A login is removed only when the server says it's gone
      // (`invalid_grant`: the refresh token expired, was revoked, was used
      // before, or belongs to another key). Anything else, like a rate limit,
      // an error on the server, or a DPoP proof rejected for a wrong clock,
      // keeps it, since logging in again wouldn't help.
      if (!loginIsGone) {
        if (dpopKey) {
          throw new DpopRefreshError(
            isOAuthError(tokensError) ? tokensError.cause : tokensError
          );
        }
        throw new LoginRefreshError(
          tokenResponse.status === 429 ? 'rate_limited' : 'server_error',
          {
            cause: tokensError,
            retryAfterMs: parseRetryAfterHeaderAsMillis(
              tokenResponse.headers.get('retry-after')
            ),
          }
        );
      }

      // The server refused this refresh token. Another process can have used
      // it first, and saved the login that replaced it: the next pass reads
      // the saved login again.
      refused = { error: tokensError, dpopKey };
      own = 'refused';
    }
  }

  /**
   * Send the refresh request. If the answer is a server error, or a success
   * that isn't JSON, send the request one more time at once.
   *
   * The server can save the new tokens and the answer can still be lost, for
   * example at a gateway. Inside its grace period the server gives the same
   * new tokens again for the same refresh token, so the second request gets
   * them. A later run, after the grace period, would get a refusal.
   */
  private async requestRefreshedTokens(
    refreshToken: string,
    dpopKey: DpopPrivateKey | undefined
  ) {
    for (let request = 1; ; request++) {
      const response = await refreshTokenRequest({
        refresh_token: refreshToken,
        dpopKey,
      });

      // A proxy or a gateway can answer with a page that isn't JSON. Its text
      // stays out of the error.
      let isJson = true;
      const result = await processTokenResponse(response, {
        dpop: Boolean(dpopKey),
      }).catch((): [TypeError] => {
        isJson = false;
        return [new TypeError('Expected the token response to be JSON')];
      });

      // A rate limit and a refusal come before the server changes the login.
      // A JSON answer that this process can't use is the same the next time.
      const canBeLostAnswer =
        response.status >= 500 || (response.ok && !isJson);
      if (!canBeLostAnswer || request === MAX_REFRESH_REQUESTS) {
        return { response, result };
      }
      output.debug(
        `Login refresh got HTTP ${response.status}, sending the request one more time.`
      );
      await sleep(REFRESH_RETRY_DELAY_MS);
    }
  }

  /**
   * Whether other processes share the login that this process holds. A run
   * stops sharing when another login is saved in its place.
   */
  private sharesSavedLogin(sharedAtStart: boolean): boolean {
    return sharedAtStart && !this.authConfig.skipWrite;
  }

  /**
   * Keep the login of this run in memory only, for the rest of the run. A
   * person can log out, log in again, or log in to another account while a
   * command runs. The run keeps its account, and what is saved stays.
   */
  private stopSavingLogin(): void {
    output.debug(
      'The saved login is no longer the login of this run. This run keeps its login and no longer saves it.'
    );
    this.authConfig = { ...this.authConfig, skipWrite: true };
  }

  /**
   * Use the saved login when another process changed it after this process
   * read it: a second CLI command, or a library that shares the login.
   *
   * A running command never changes its account. The saved login replaces
   * the login here only when it's the same user's. While the login here is
   * `expired`, it must also be newer: an older one is left over from a
   * process that saved late. In every other case the login here is sent
   * first. After the server `refused` it, a saved login of another user stays
   * saved and unused, and one of an unknown user gives `unidentified`.
   */
  private async useSavedLogin(own: 'expired' | 'refused'): Promise<LoginInUse> {
    for (let read = 1; read <= MAX_SAVED_LOGIN_READS; read++) {
      const saved = await this.readSavedLoginTwice();
      if (saved.status === 'unreadable') {
        output.debug("Couldn't read the saved login.");
        return 'unreadable';
      }
      if (saved.status === 'missing') {
        return 'own';
      }

      const current = this.authConfig;
      const next = saved.authConfig;
      if (isSameLogin(next, current)) {
        return 'own';
      }

      const user = await this.savedLoginUser(next);
      // The answer of the server took time. If another login was saved
      // meanwhile, `next` is no longer the saved login: read it again.
      if (!this.isSavedLogin(next)) {
        continue;
      }

      if (user === 'other') {
        this.stopSavingLogin();
        return 'own';
      }
      if (own === 'expired') {
        if (user !== 'same' || !isNewerLogin(next, current)) {
          return 'own';
        }
      } else if (user !== 'same') {
        return 'unidentified';
      }

      if (next.token !== current.token) {
        this.user = undefined;
        this.userPromise = undefined;
        this.teams = undefined;
        this.teamsPromise = undefined;
      }
      // The process that saved this login deleted the DPoP key of the login
      // it replaced, so that key isn't released here. A library saves no
      // user id: this run keeps the id that it verified, or it could not
      // verify the next saved login.
      this.authConfig = {
        ...next,
        userId: current.userId,
        cachedUser: next.cachedUser ?? current.cachedUser,
      };
      return 'saved';
    }

    // The saved login changed at each read.
    return own === 'refused' ? 'unidentified' : 'own';
  }

  /**
   * Read the saved login, and read it one more time if it can't be read. A
   * program that writes the file in place leaves it incomplete for a moment.
   */
  private async readSavedLoginTwice(): Promise<SavedLogin> {
    const saved = readSavedLogin(this.config);
    if (saved.status !== 'unreadable') {
      return saved;
    }
    await sleep(SAVED_LOGIN_READ_RETRY_MS);
    return readSavedLogin(this.config);
  }

  /** Whether `login` is the login that is saved at this moment. */
  private isSavedLogin(login: AuthConfig): boolean {
    const saved = readSavedLogin(this.config);
    return saved.status === 'found' && isSameLogin(saved.authConfig, login);
  }

  /**
   * Save details of the login, such as the user id, only while the saved
   * login is the one that this process holds. Another process can have saved
   * a new login, and a write of the login here would replace it.
   */
  persistLoginDetails(): void {
    if (!this.authConfig.skipWrite && !this.isSavedLogin(this.authConfig)) {
      output.debug(
        'The saved login is not the login of this run, so its details were not saved.'
      );
      return;
    }
    this.persistAuthConfig();
  }

  /**
   * Whether `saved` is the login of the user of this run. `vercel login` and
   * the libraries that share the login save no user id: for those, the server
   * says whose the access token is. `unknown`: this run doesn't know its
   * user, or the server can't identify the saved token.
   */
  private async savedLoginUser(
    saved: AuthConfig
  ): Promise<'same' | 'other' | 'unknown'> {
    const own = this.authConfig.userId;
    if (!own) {
      return 'unknown';
    }
    let theirs = saved.userId;
    if (!theirs && saved.token && isValidAccessToken(saved)) {
      theirs = await introspectTokenUserId(this.apiUrl, saved.token);
    }
    if (!theirs) {
      return 'unknown';
    }
    return theirs === own ? 'same' : 'other';
  }

  /**
   * After a refresh of `sent` succeeded: whether this run can save the new
   * tokens. It can while the saved login is still its own: the login that was
   * sent, or the same new tokens, which the server gives to each process that
   * refreshes within its grace period. It can also replace an older login of
   * the same user, which a process left when it saved late.
   *
   * In every other case the run keeps the new tokens in memory only. A newer
   * login is another session. No saved login means that a person logged out.
   * A file that can't be read is never reset.
   */
  private async canSaveRefreshedLogin(
    sent: AuthConfig,
    newToken: string
  ): Promise<boolean> {
    const saved = await this.readSavedLoginTwice();
    if (saved.status !== 'found') {
      return false;
    }
    const next = saved.authConfig;
    if (isSameLogin(next, sent) || next.token === newToken) {
      return true;
    }
    return (
      !isNewerLogin(next, sent) &&
      Boolean(sent.userId) &&
      next.userId === sent.userId
    );
  }

  private unreadableLoginError(cause?: unknown): LoginRefreshError {
    return new LoginRefreshError('unreadable_login', {
      cause,
      file: getSavedLoginFilePath(this.authConfig),
    });
  }

  /** Remove the login that the server refused, to force a new login. */
  private removeRefusedLogin(dpopKey: DpopPrivateKey | undefined): void {
    output.debug('Error refreshing token, emptying auth config.');
    const serverAsked = usesServerAskedDpopLogin(this.config);
    this.emptyAuthConfig();
    this.persistAuthConfig();
    // Say why the DPoP login is gone, or a DPoP failure looks like an
    // ordinary logout. A person who did not ask for the DPoP login gets the
    // ordinary message.
    if (dpopKey && !serverAsked) {
      output.warning(
        `Couldn't refresh your DPoP login, so it was removed. To log in with DPoP again, run ${dpopLoginCommand()}.`
      );
    }
  }

  getGlobalPathConfig(): string {
    const confFlag = this.getParsedArgs().flags['--global-config'];

    if (typeof confFlag === 'string') {
      return resolve(getInvocationCwd(), confFlag);
    }

    return getSharedGlobalPathConfig();
  }

  async readConfig<S extends z.ZodType>(
    fileName: string,
    schema: S
  ): Promise<z.output<S>> {
    const filePath = join(this.getGlobalPathConfig(), fileName);
    return readSharedConfigFile(filePath, schema);
  }

  async maybeReadConfig<S extends z.ZodType>(
    fileName: string,
    schema: S
  ): Promise<z.output<S> | null> {
    try {
      return await this.readConfig(fileName, schema);
    } catch {
      return null;
    }
  }

  async writeConfig<S extends z.ZodType>(
    fileName: string,
    schema: S,
    value: z.output<S>
  ): Promise<void> {
    const filePath = join(this.getGlobalPathConfig(), fileName);
    writeSharedConfigFile(filePath, schema, value);
  }

  updateConfig(config: Partial<GlobalConfig>) {
    this.config = { ...this.config, ...config };
    if ('currentTeam' in config) {
      this.savedTeam = config.currentTeam;
    }
  }

  writeToConfigFile(config: GlobalConfig = this.config) {
    writeToConfigFile({ ...config, currentTeam: this.savedTeam });
  }

  /** Whether this run ignores the saved team and hasn't chosen one yet. */
  isTeamUnchosen(): boolean {
    return this.ignoresSavedTeam && this.config.currentTeam === TEAM_NOT_CHOSEN;
  }

  /**
   * Whether a request would send this run's team before one is chosen: it
   * names no account or `teamId` of its own and doesn't opt out (see the
   * matching branch in `_fetch`).
   */
  private needsTeamChoice(url: string, opts: FetchOptions): boolean {
    return (
      this.isTeamUnchosen() &&
      !opts.teamOptional &&
      !opts.accountId &&
      opts.useCurrentTeam !== false &&
      !new URL(url, this.apiUrl).searchParams.has('teamId')
    );
  }

  /**
   * Chooses the team for a run that ignores the saved team (see
   * `resolveAgentTeam`). Callers that start while a choice is in flight share
   * it. With `ask: false`, several teams leave it unchosen instead of
   * stopping with `missing_scope`.
   */
  chooseTeam({ ask = true }: { ask?: boolean } = {}): Promise<void> {
    if (!ask) {
      return this.applyTeamChoice(false);
    }
    this.teamChoice ??= this.applyTeamChoice(true).finally(() => {
      this.teamChoice = undefined;
    });
    return this.teamChoice;
  }

  private async applyTeamChoice(ask: boolean): Promise<void> {
    const { resolveAgentTeam } = await import('./resolve-agent-team');
    const team = await resolveAgentTeam(this, { ask });
    if (team !== null && this.isTeamUnchosen()) {
      this.config.currentTeam = team;
    }
  }

  /**
   * This run's team, choosing it first if the run ignores the saved team and
   * hasn't picked one yet. For code that needs the team before any request.
   * With `ask: false`, returns `undefined` instead of stopping to ask when
   * the team can't be told.
   */
  async resolveCurrentTeam({
    ask = true,
  }: {
    ask?: boolean;
  } = {}): Promise<string | undefined> {
    if (this.isTeamUnchosen()) {
      await this.chooseTeam({ ask });
    }
    return this.isTeamUnchosen() ? undefined : this.config.currentTeam;
  }

  updateAuthConfig(authConfig: Partial<AuthConfig>) {
    if (authConfig.token && authConfig.token !== this.authConfig.token) {
      this.user = undefined;
      this.userPromise = undefined;
      this.teams = undefined;
      this.teamsPromise = undefined;
    }
    if ('dpop' in authConfig) {
      this.releaseDpopKey(authConfig.dpop?.key);
    }
    this.authConfig = { ...this.authConfig, ...authConfig };
  }

  emptyAuthConfig() {
    this.user = undefined;
    this.userPromise = undefined;
    this.teams = undefined;
    this.teamsPromise = undefined;
    this.releaseDpopKey(undefined);
    this.authConfig = this.authConfig.skipWrite ? { skipWrite: true } : {};
  }

  /**
   * Mark the login's DPoP key for deletion when the login stops using it. It
   * is deleted only once the change is saved, since until then the saved
   * login still signs with it.
   */
  private releaseDpopKey(nextKey: DpopPrivateKey | undefined) {
    const key = this.authConfig.dpop?.key;
    if (key && !isSameDpopKey(key, nextKey)) {
      this.retiredDpopKeys.push(key);
    }
  }

  persistAuthConfig() {
    persistAuthConfig(this.authConfig, this.config);
    if (this.authConfig.skipWrite) {
      return;
    }
    // The DPoP login that the server asked for is removed or replaced.
    if (usesServerAskedDpopLogin(this.config) && !this.authConfig.dpop) {
      setDpopLoginMark(this.config, false);
    }
    const currentKey = this.authConfig.dpop?.key;
    for (const key of this.retiredDpopKeys.splice(0)) {
      if (!isSameDpopKey(key, currentKey)) {
        deleteDpopKey(key);
      }
    }
  }

  /**
   * Confirms DELETE operations with the user.
   *
   * - DELETE operations always require confirmation (unless --dangerously-skip-permissions is used)
   * - When running under an AI agent with --dangerously-skip-permissions,
   *   a warning is displayed for visibility
   *
   * @param url The URL of the request. The prompt shows it to the person who
   *   approves the operation, so it must be the exact target.
   * @param method The HTTP method of the request.
   * @param loggedUrl The URL for the warning of an agent run, which is in the
   *   captured output of the agent. Pass a URL without secret values.
   * @returns true if the operation should proceed, false if canceled
   */
  async confirmMutatingOperation(
    url: string,
    method: string | undefined,
    loggedUrl = url
  ): Promise<boolean> {
    const normalizedMethod = (method || 'GET').toUpperCase();
    const isDelete = normalizedMethod === 'DELETE';

    // Only DELETE operations require confirmation
    if (!isDelete) {
      return true;
    }

    // Show agent mode warning when --dangerously-skip-permissions is used
    if (this.isAgent && this.dangerouslySkipPermissions) {
      const agentInfo = this.agentName ? ` (${this.agentName})` : '';
      output.print('\n');
      output.print(
        bgRed(white(bold(' ⚠ WARNING '))) +
          red(bold(' AGENT MODE - DELETE CONFIRMATION BYPASSED\n'))
      );
      output.print(
        yellow(
          `  An AI agent${agentInfo} is executing a ${bold('DELETE')} request with --dangerously-skip-permissions option.\n`
        )
      );
      output.print(
        yellow(`  This operation will delete data: ${bold(loggedUrl)}\n`)
      );
      output.print(
        yellow(
          `  The --dangerously-skip-permissions option has bypassed the confirmation prompt.\n\n`
        )
      );
    }

    // If --dangerously-skip-permissions flag is set, skip confirmation
    if (this.dangerouslySkipPermissions) {
      return true;
    }

    // Check if we have a TTY for interactive prompts
    if (!this.stdin.isTTY) {
      output.error(
        `DELETE operations require confirmation. Use ${bold('--dangerously-skip-permissions')} to skip confirmation in non-interactive mode.`
      );
      return false;
    }

    // Prompt for DELETE confirmation
    const message = `You are about to perform a ${red(bold('DELETE'))} operation on:\n  ${bold(url)}\n\nAre you sure you want to proceed?`;

    output.print('\n');
    const confirmed = await this.input.confirm(message, false);
    output.print('\n');

    if (!confirmed) {
      output.log('Operation canceled by user.');
    }

    return confirmed;
  }

  private sendsAuthHeaders(url: string): boolean {
    try {
      const target = new URL(url, this.apiUrl);
      if (target.origin === new URL(this.apiUrl).origin) {
        return true;
      }
      return target.protocol === 'https:' && AUTH_HOSTS.has(target.hostname);
    } catch {
      return false;
    }
  }

  /**
   * Reloads a newer saved login for the same user when a request using a saved
   * login is rejected as invalid/revoked. Handles concurrent in-flight requests
   * on the same `Client`: if another request already adopted a newer login
   * since `tokenSent`/`dpopKeySent` was used, returns `true` immediately so
   * this caller also retries with the new credentials.
   */
  private async reloadSavedLoginAfterRejection(
    tokenSent?: string,
    dpopKeySent?: DpopPrivateKey
  ): Promise<boolean> {
    if (this.authConfig.tokenSource || this.authConfig.skipWrite) {
      return false;
    }
    const alreadyReplaced = () =>
      Boolean(
        (tokenSent &&
          this.authConfig.token &&
          this.authConfig.token !== tokenSent) ||
          (dpopKeySent &&
            !isSameDpopKey(dpopKeySent, this.authConfig.dpop?.key))
      );
    if (alreadyReplaced()) {
      return true;
    }
    this.savedLoginReload ??= this.useSavedLogin('refused').finally(() => {
      this.savedLoginReload = undefined;
    });
    const inUse = await this.savedLoginReload;
    return inUse === 'saved' || alreadyReplaced();
  }

  /**
   * The auth headers for one request with the current login: `Bearer` for a
   * normal login, or `DPoP` and a proof signed for this method and URL for a
   * DPoP login. Build them for every request to an approved origin, retries
   * included, and pass this to code that makes its own requests, like
   * `@vercel/client`. Give `onResponse` each response, so a DPoP login keeps
   * the server's nonce.
   */
  getAuthHeaders = Object.assign(
    async (method: string, url: string): Promise<Record<string, string>> => {
      const { token, dpop } = this.authConfig;
      if (!token || !this.sendsAuthHeaders(url)) {
        return {};
      }
      if (!dpop) {
        return { authorization: `Bearer ${token}` };
      }
      return {
        authorization: `DPoP ${token}`,
        dpop: createDpopProof(dpop.key, { method, url, accessToken: token }),
      };
    },
    {
      onResponse: (
        url: string,
        headers: { get(name: string): string | null }
      ): void => {
        if (this.authConfig.dpop) {
          rememberDpopResponse(url, headers);
        }
      },
      onAuthError: async (
        res: { status: number; clone(): { json(): Promise<unknown> } },
        authorization?: string
      ): Promise<boolean> => {
        if (this.authConfig.tokenSource || this.authConfig.skipWrite) {
          return false;
        }
        let body: unknown;
        try {
          body = await res.clone().json();
        } catch {
          return false;
        }
        const errObj =
          typeof body === 'object' && body !== null
            ? ((
                body as {
                  error?: Record<string, unknown>;
                  err?: Record<string, unknown>;
                }
              ).error ?? (body as { err?: Record<string, unknown> }).err)
            : undefined;
        if (
          !isInvalidTokenApiError({
            status: res.status,
            invalidToken: errObj?.invalidToken,
            missingToken: errObj?.missingToken,
          })
        ) {
          return false;
        }
        const tokenSent = authorization?.match(
          /^(?:Bearer|DPoP)\s+(.+)$/i
        )?.[1];
        const reloaded = await this.reloadSavedLoginAfterRejection(tokenSent);
        if (reloaded) {
          output.debug(
            'Another process saved a new login; retrying request with the saved login.'
          );
        }
        return reloaded;
      },
    }
  );

  /**
   * Send one request with the headers from `getAuthHeaders`. When a DPoP
   * server rejects the proof for its nonce or a wrong clock, send it once
   * more with a new proof, unless its body is a stream that was already read.
   * When an authorized API returns a SAML 403 with a team ID, re-authenticate
   * once and resend the request if its body can be resent.
   */
  async fetchWithAuthHeaders(
    method: string,
    url: string,
    body: unknown,
    send: (authHeaders: Record<string, string>) => Promise<Response>,
    opts?: { skipSamlReauth?: boolean }
  ): Promise<Response> {
    const sendWithDpopRetry = async (): Promise<Response> => {
      const authHeaders = await this.getAuthHeaders(method, url);
      const response = await send(authHeaders);
      const resend =
        Boolean(this.authConfig.dpop) &&
        canResend(body) &&
        (await shouldResendDpopRequest(response, authHeaders.dpop));
      this.getAuthHeaders.onResponse(url, response.headers);
      if (!resend) {
        rememberUnansweredDpopChallenge(response);
        return response;
      }
      await response.body?.cancel();
      const retried = await send(await this.getAuthHeaders(method, url));
      this.getAuthHeaders.onResponse(url, retried.headers);
      rememberUnansweredDpopChallenge(retried);
      return retried;
    };

    const response = await sendWithDpopRetry();
    if (
      opts?.skipSamlReauth ||
      response.status !== 403 ||
      !canResend(body) ||
      !this.sendsAuthHeaders(url) ||
      (response.url && !this.sendsAuthHeaders(response.url)) ||
      typeof response.clone !== 'function'
    ) {
      return response;
    }

    const error = await responseError(response.clone());
    if (!isSAMLError(error) || !error.teamId) {
      return response;
    }

    try {
      await this.reauthenticate(error);
    } catch (reauthError) {
      await response.body?.cancel();
      const normalized = normalizeError(reauthError);
      samlReauthErrors.add(normalized);
      throw normalized;
    }

    await response.body?.cancel();
    return sendWithDpopRetry();
  }

  private async _fetch(
    _url: string,
    opts: FetchOptions = {},
    request?: TraceContext,
    sent?: {
      token?: string;
      dpopKey?: NonNullable<AuthConfig['dpop']>['key'];
    }
  ) {
    const url = new URL(_url, this.apiUrl);

    if (opts.accountId || opts.useCurrentTeam !== false) {
      if (opts.accountId) {
        // The current team can be a `--scope` slug the token can't resolve
        // to an ID (see `resolveUnreadableScope`). The API reads `teamId` as
        // an ID or a slug, so it's sent as it is, never as a personal account.
        if (
          opts.accountId.startsWith('team_') ||
          opts.accountId === this.config.currentTeam
        ) {
          url.searchParams.set('teamId', opts.accountId);
        } else {
          url.searchParams.delete('teamId');
        }
      } else if (
        opts.useCurrentTeam !== false &&
        this.config.currentTeam &&
        !url.searchParams.has('teamId')
      ) {
        url.searchParams.set('teamId', this.config.currentTeam);
      }
    }

    const headers = new globalThis.Headers(opts.headers);
    headers.set('user-agent', ua);
    if (DOMAINS_API_PATH.test(url.pathname)) {
      headers.set('x-vercel-cli-version', pkg.version);
    }
    if (this.agentName) {
      headers.set('x-ai-agent', this.agentName);
    }
    headers.set(
      'x-vercel-cli-session-id',
      this.telemetryEventStore.currentSessionId
    );
    headers.set(
      'x-vercel-cli-invocation-id',
      this.telemetryEventStore.currentInvocationId
    );

    await this.ensureAuthorized();
    if (sent) {
      sent.token = this.authConfig.token;
      sent.dpopKey = this.authConfig.dpop?.key;
    }

    let body;
    if (isJSONObject(opts.body)) {
      body = JSON.stringify(opts.body);
      headers.set('content-type', 'application/json; charset=utf-8');
    } else {
      body = opts.body;
    }

    // This runs once per retry, so each attempt gets a new DPoP proof.
    const method = opts.method || 'GET';
    const headersSpan = startTrace(request, 'vc.cli.api.headers')?.span;
    try {
      const response = await this.fetchWithAuthHeaders(
        method,
        url.href,
        body,
        authHeaders => {
          if (sent) {
            sent.token =
              authHeaders.authorization?.match(
                /^(?:Bearer|DPoP)\s+(.+)$/i
              )?.[1] ?? this.authConfig.token;
            sent.dpopKey = this.authConfig.dpop?.key;
          }
          const attemptHeaders = new globalThis.Headers(headers);
          for (const [name, value] of Object.entries(authHeaders)) {
            attemptHeaders.set(name, value);
          }
          const requestId = this.requestIdCounter++;
          return output.time(
            res => {
              if (res) {
                return `#${requestId} ← ${res.status} ${
                  res.statusText
                }: ${res.headers.get('x-vercel-id')}`;
              } else {
                return `#${requestId} → ${method} ${opts.redactUrl ? `${url.origin}/<redacted>` : opts.redactQuery ? `${url.origin}${url.pathname}` : url.href}`;
              }
            },
            fetch(url, { ...opts, headers: attemptHeaders, body })
          );
        },
        { skipSamlReauth: opts.skipSamlReauth }
      );
      headersSpan?.setAttributes({ http_status_code: String(response.status) });
      request?.span.setAttributes({
        http_status_code: String(response.status),
      });
      traceResponseBody(response, request?.span, request?.budget);
      return response;
    } catch (error) {
      headersSpan?.setAttributes({ error: 'true' });
      throw error;
    } finally {
      headersSpan?.stop();
    }
  }

  fetch(url: string, opts: FetchOptions & { json: false }): Promise<Response>;
  fetch<T>(url: string, opts?: FetchOptions): Promise<T>;
  async fetch(url: string, opts: FetchOptions = {}) {
    // Never send a request without a team the run chose: an empty `teamId`
    // silently targets the personal account. Choose before the retry loop so
    // a failure here (a revoked token) isn't retried.
    if (this.needsTeamChoice(url, opts)) {
      await this.chooseTeam();
    }

    // Started after team choice, which can wait on a prompt. Capped so long
    // polling commands keep a bounded trace.
    let request: TraceContext | undefined;
    if (
      this.rootSpan &&
      this.telemetryEventStore.enabled &&
      this.tracedRequests < MAX_TRACED_REQUESTS
    ) {
      this.tracedRequests++;
      request = startTrace(
        this.getTraceContext(),
        'vc.cli.api.request',
        requestTraceAttributes(url, opts.method)
      );
    }
    try {
      return await this.fetchWithRetry(url, opts, request);
    } catch (error) {
      request?.span.setAttributes({ error: 'true' });
      throw error;
    } finally {
      request?.span.stop();
    }
  }

  private fetchWithRetry(
    url: string,
    opts: FetchOptions,
    request?: TraceContext
  ) {
    let reloadedSavedLogin = false;
    const maxRetries = opts.retry?.retries ?? DEFAULT_RETRIES;

    return this.retry(async (bail, attempt) => {
      let res: Awaited<ReturnType<Client['_fetch']>>;
      let error: Awaited<ReturnType<typeof responseError>> | undefined;

      for (;;) {
        const sent: {
          token?: string;
          dpopKey?: NonNullable<AuthConfig['dpop']>['key'];
        } = {
          token: this.authConfig.token,
          dpopKey: this.authConfig.dpop?.key,
        };
        try {
          res = await this._fetch(url, opts, request, sent);
        } catch (err: unknown) {
          // `TimeoutError` as well as `AbortError`: a deadline set with
          // `AbortSignal.timeout()` rejects under the former name, and the
          // signal stays aborted afterwards. Retrying one is three more round
          // trips that cannot do anything but reject again on a dead signal —
          // and against a metered API, three more against the caller's quota.
          if (
            err instanceof Error &&
            (err.name === 'AbortError' || err.name === 'TimeoutError')
          ) {
            return bail(err);
          }
          // If another process replaced the saved login and retired the old
          // hardware key (for example on Windows TPM), adopt the newer login
          // once before failing with `DpopKeyUnavailableError`.
          if (err instanceof DpopKeyUnavailableError) {
            if (!reloadedSavedLogin) {
              reloadedSavedLogin = true;
              if (
                await this.reloadSavedLoginAfterRejection(
                  sent.token,
                  sent.dpopKey
                )
              ) {
                output.debug(
                  'Another process saved a new login; retrying request with the saved login.'
                );
                continue;
              }
            }
            return bail(err);
          }
          // The login couldn't be refreshed: retrying would refresh again.
          if (
            err instanceof DpopRefreshError ||
            err instanceof LoginRefreshError
          ) {
            return bail(err);
          }
          // SAML re-authentication failed or was refused: do not retry.
          if (isSamlReauthError(err)) {
            return bail(err);
          }
          throw err;
        }

        printIndications(res);

        if (res.ok) {
          error = undefined;
          break;
        }

        // Return 3xx responses directly when manual redirect is requested
        if (
          opts.redirect === 'manual' &&
          res.status >= 300 &&
          res.status < 400
        ) {
          return res;
        }

        error = await responseError(res);

        // If another process ran `vercel login` or SAML step-up and revoked
        // this process's session, reload the newer saved login for the same
        // user once and resend the request (authentication failed before the
        // server executed the request).
        if (!reloadedSavedLogin && isInvalidTokenApiError(error)) {
          reloadedSavedLogin = true;
          if (
            await this.reloadSavedLoginAfterRejection(sent.token, sent.dpopKey)
          ) {
            output.debug(
              'Another process saved a new login; retrying request with the saved login.'
            );
            continue;
          }
        }

        break;
      }

      if (error) {
        if (res.status === 429 && (opts.bailOn429 || this.noRetry)) {
          return bail(error);
        } else if (
          res.status === 504 &&
          opts.gatewayTimeoutRetries !== undefined &&
          attempt > opts.gatewayTimeoutRetries
        ) {
          error.retries = attempt - 1;
          return bail(error);
        } else if (typeof error.retryAfterMs === 'number') {
          if (this.noRetry || attempt > maxRetries) {
            return bail(error);
          }
          // Respect the Retry-After header and then try again below.
          // This covers 429 responses which would otherwise bail out
          //
          // The `Retry-After` header from the api tells us when the next rate
          // limit token is available. There may only be a single rate limit
          // token available at that time. Add a random skew to prevent creating
          // a thundering herd.
          //
          // Many of our APIs use 1 minute rate limit buckets, so 30s of skew is
          // likely more than enough.
          //
          // Note: The `async-retry` library already provides some random skew
          // by default, but it provides much less skew, because it's not aware
          // of rate limits.
          const randomSkewMs = 30_000 * Math.random();
          const waitMs = error.retryAfterMs + randomSkewMs;
          warnRetryAfterWait({
            status: res.status,
            waitMs,
            retryAfterMs: error.retryAfterMs,
            attempt,
            maxRetries,
          });
          try {
            await (opts.signal ? sleep(waitMs, opts.signal) : sleep(waitMs));
          } catch (sleepError) {
            return bail(normalizeError(sleepError));
          }
        } else if (res.status >= 400 && res.status < 500) {
          // Any other 4xx should bail without retrying
          return bail(error);
        }

        // Retry
        throw error;
      }

      if (opts.json === false) {
        return res;
      }

      const contentType = res.headers.get('content-type');
      if (!contentType) {
        return null;
      }

      return contentType.includes('application/json') ? res.json() : res;
    }, opts.retry);
  }

  async *fetchPaginated<T>(
    url: string | URL,
    opts?: FetchOptions
  ): AsyncGenerator<T & { pagination: PaginationOptions }> {
    const endpoint =
      typeof url === 'string' ? new URL(url, this.apiUrl) : new URL(url.href);
    if (!endpoint.searchParams.has('limit')) {
      endpoint.searchParams.set('limit', '100');
    }
    let next: number | null | undefined;
    do {
      if (next) {
        // Small sleep to avoid rate limiting
        await sleep(100);
        endpoint.searchParams.set('until', String(next));
      }
      const res = await this.fetch<T & { pagination: PaginationOptions }>(
        endpoint.href,
        opts
      );
      yield res;
      next = res.pagination?.next;
    } while (next);
  }

  reauthenticate = (error: SAMLError): Promise<void> => {
    const key = error.teamId ?? '';
    const existing = this.reauthByScope.get(key);
    if (existing) {
      return existing;
    }

    const run = this.reauthQueue.then(async () => {
      const { default: reauthenticate } = await import(
        './login/reauthenticate'
      );
      const result = await reauthenticate(this, error);

      if (typeof result === 'number') {
        if (error instanceof APIError) {
          output.prettyError(error);
        } else {
          output.error(
            `Failed to re-authenticate for ${bold(error.scope)} scope`
          );
        }
        throw error;
      }
    });

    const settled = run.then(
      () => {
        this.reauthByScope.delete(key);
      },
      err => {
        this.reauthByScope.delete(key);
        throw err;
      }
    );

    // Advance the queue without propagating rejections to later teams.
    this.reauthQueue = settled.catch(() => {});
    this.reauthByScope.set(key, settled);
    return settled;
  };

  _onRetry = () => {
    // Intermediate errors may contain credentials echoed by the API.
    output.debug('Retrying request…');
  };

  get cwd(): string {
    return process.cwd();
  }

  set cwd(v: string) {
    process.chdir(v);
  }
}
