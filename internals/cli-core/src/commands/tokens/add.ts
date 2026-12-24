import open from 'open';
import { getPlatformEnv } from '@vercel/build-utils';
import { KNOWN_AGENTS } from '@vercel/detect-agent';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import { addSubcommand } from './command';
import { validateJsonOutput } from '../../util/output-format';
import output from '../../output-manager';
import {
  openUrlInBrowserCommand,
  outputActionRequired,
  outputAgentError,
  shouldEmitNonInteractiveCommandError,
} from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { quoteArg } from '../../util/flags/quote-arg';
import { getCommandNamePlain } from '../../util/pkg-name';
import {
  stripSensitiveAuthArgs,
  TOKEN_PLACEHOLDER,
} from '../../util/redact-args';
import { detectExplicitScope, getLocalOrgId } from '../../util/get-scope';
import getUser from '../../util/get-user';
import { remoteText } from '../../util/output/remote-text';
import { trackCreatedId } from '../../util/telemetry/created-id';

interface TokenScope {
  type?: string;
  teamId?: string;
}

interface CreateTokenResponse {
  token?: {
    id?: string;
    name?: string;
    scopes?: TokenScope[];
    projectId?: string;
    /** A project token's access mode. An OAuth token has a list here. */
    scope?: string | string[];
    expiresAt?: number;
  };
  bearerToken?: string;
}

const VERCEL_ACCOUNT_TOKENS_URL = 'https://vercel.com/account/tokens';

const CLASSIC_TOKEN_GUIDANCE = `Creating a new token requires a classic personal access token. Sessions from "vercel login" use OAuth and cannot call the create-token API.

What to do:
  • Open the dashboard and create a classic token: Account → Settings → Tokens (${VERCEL_ACCOUNT_TOKENS_URL})
  • Authenticate the CLI with that token: set VERCEL_TOKEN to the token value, or use --token <token>
  • Run this command again with the same arguments.`;

const CLASSIC_TOKEN_AGENT_HINT = `The Vercel API only allows creating personal tokens when the CLI is authenticated with a classic personal access token (dashboard: Account → Settings → Tokens). OAuth login cannot mint new tokens. After creating a classic token, set VERCEL_TOKEN or pass --token, then re-run the same command.`;

const USER_SCOPE_GUIDANCE = `Your token is classic but does not include full user (account) scope, so the API cannot create a new personal token.

Common cases:
  • Team-only, project-only, or limited product tokens (for example some "vcp_" tokens) cannot mint new tokens.
  • Create a new classic token in the dashboard (Account → Settings → Tokens) with access to your personal account / full token permissions.
  • Then set VERCEL_TOKEN or use --token with that value and run this command again.`;

const USER_SCOPE_AGENT_HINT = `Creating a personal token requires a classic token that includes full user account scope. Team-scoped, project-scoped, or narrow product tokens are rejected with HTTP 403. Create a classic personal access token at ${VERCEL_ACCOUNT_TOKENS_URL} with account-level access, set VERCEL_TOKEN or --token, then re-run.`;

// The recovery names `--scope`, not `vercel switch`: a classic token usually
// comes from `--token` or `VERCEL_TOKEN`, and both make the CLI ignore the
// saved team.
const PROJECT_TOKEN_TEAM_REQUIRED =
  "Can't create a project token without a team.";
const PROJECT_TOKEN_TEAM_HINT =
  'A token that is scoped to the team that owns the project needs no --scope.';

/** The dashboard's name for a token that is not limited to a team. */
const FULL_ACCOUNT_SCOPE = 'Full Account (every team you belong to)';

function normalizeApiMessage(message: string): string {
  return message.replace(/\s*\(\d{3}\)\s*$/, '').trim();
}

/**
 * The scope the API reports for the new token, or `undefined` when the
 * response states none. The receipt never shows a scope the API didn't
 * confirm.
 */
function describeTokenScope(
  token: CreateTokenResponse['token']
): string | undefined {
  // The token exists by now, so a malformed entry must not stop the receipt.
  const scopes = Array.isArray(token?.scopes)
    ? token.scopes.filter(
        (scope): scope is TokenScope =>
          typeof scope === 'object' && scope !== null
      )
    : [];
  // A user scope reaches every team, whatever team scopes come with it.
  if (scopes.some(scope => scope.type === 'user')) {
    return FULL_ACCOUNT_SCOPE;
  }
  const teamIds = scopes.flatMap(scope =>
    scope.type === 'team' && typeof scope.teamId === 'string'
      ? [remoteText(scope.teamId)]
      : []
  );
  if (teamIds.length === 0) {
    return undefined;
  }
  const teams = `${teamIds.length === 1 ? 'team' : 'teams'} ${teamIds.join(', ')}`;
  if (typeof token?.projectId !== 'string') {
    return teams;
  }
  const project = `project ${remoteText(token.projectId)} in ${teams}`;
  // Only `project-only` limits the token to the project. The API reads any
  // other mode, or none, as the legacy `account` mode, which also reads other
  // resources. The receipt never states the narrower scope without proof.
  return token.scope === 'project-only'
    ? project
    : `${project}, with read access to other team and account resources`;
}

/**
 * An argument quoted for a shell, because a token name can hold spaces.
 * `--project=prj_123` needs no quotes; `quoteArg` would add them for "=".
 */
function quoteForRerun(arg: string): string {
  return /^-[A-Za-z0-9_./@:=-]+$/.test(arg) ? arg : quoteArg(arg);
}

function getSanitizedRerunCommand(client: Client): string {
  // The guidance has the user set VERCEL_TOKEN to a classic token for this
  // re-run, so it passes no `--token`, which would win over VERCEL_TOKEN, not
  // even the `--token VERCEL_TOKEN` placeholder kept beside `--api`.
  const rerunArgs = stripSensitiveAuthArgs(client.argv.slice(2)).filter(
    (arg, i, args) =>
      !(arg === '--token' && args[i + 1] === TOKEN_PLACEHOLDER) &&
      !(arg === TOKEN_PLACEHOLDER && args[i - 1] === '--token')
  );
  return getCommandNamePlain(rerunArgs.map(quoteForRerun).join(' ').trim());
}

const TEAM_OPTIONS = new Set(['--scope', '--team', '-S', '-T']);

/**
 * This run's command with `--scope <TEAM>` in place of its team options,
 * without its credentials.
 */
function buildRerunWithTeamPlaceholder(client: Client): string {
  const args = stripSensitiveAuthArgs(client.argv.slice(2));
  const kept: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (TEAM_OPTIONS.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith('--scope=') || arg.startsWith('--team=')) {
      continue;
    }
    kept.push(quoteForRerun(arg));
  }
  return getCommandNamePlain(`${kept.join(' ')} --scope <TEAM>`);
}

type TeamSource = 'VERCEL_ORG_ID' | 'the linked project';

interface PinnedTeam {
  /** Where the team came from, when the variable or the link selected one. */
  source?: TeamSource;
  /** A `VERCEL_ORG_ID` that names no team and isn't the user's own account. */
  invalidOrgId?: string;
}

/**
 * `VERCEL_ORG_ID`, or else a directory linked to a team, selects that team
 * for a run without `--scope`. The variable outranks the link, as it does in
 * `resolveAgentTeam`. A link to a personal account, or the user's own account
 * ID in the variable, selects no team, so it never widens the token past the
 * team the run already has. Any other value of the variable is a mistake: it
 * fails, and never falls back to the link or to a Full Account token. Runs
 * that ignore the saved team choose theirs in `Client.chooseTeam`.
 */
async function applyPinnedTeam(client: Client): Promise<PinnedTeam> {
  if (client.ignoresSavedTeam || detectExplicitScope(client)) {
    return {};
  }
  const envOrgId = getPlatformEnv('ORG_ID');
  if (!envOrgId) {
    const linkedOrgId = await getLocalOrgId(client);
    if (!linkedOrgId?.startsWith('team_')) {
      return {};
    }
    client.config.currentTeam = linkedOrgId;
    return { source: 'the linked project' };
  }
  if (envOrgId.startsWith('team_')) {
    client.config.currentTeam = envOrgId;
    return { source: 'VERCEL_ORG_ID' };
  }
  const userId = await getUser(client).then(
    user => user.id,
    () => undefined
  );
  return userId === envOrgId ? {} : { invalidOrgId: envOrgId };
}

/**
 * `--scope` or `--team` with an empty value. The entry point parses these
 * options, and reads an empty value as no team.
 */
function findEmptyTeamOption(client: Client): '--scope' | '--team' | undefined {
  const { flags } = parseArguments(
    client.argv.slice(2),
    {},
    { permissive: true, warnDeprecated: false }
  );
  return (['--scope', '--team'] as const).find(option => {
    const value = flags[option];
    return typeof value === 'string' && value.trim() === '';
  });
}

/** An error found before the create request. A usage error exits with 2. */
function failBeforeRequest(
  client: Client,
  reason: string,
  message: string,
  exitCode = 2
): number {
  if (shouldEmitNonInteractiveCommandError(client)) {
    outputAgentError(client, { status: 'error', reason, message }, exitCode);
  }
  output.error(message);
  return exitCode;
}

const CLASSIC_TOKEN_REQUIRED_MESSAGES = new Set([
  'Only user authentication tokens can be used to create new tokens.',
  'Cannot create tokens for this app.',
]);

function isClassicTokenRequiredForCreateError(err: unknown): boolean {
  if (!isAPIError(err) || err.status !== 403) {
    return false;
  }
  const raw = err.serverMessage || err.message;
  return CLASSIC_TOKEN_REQUIRED_MESSAGES.has(normalizeApiMessage(raw));
}

function isTokenUserScopeRequiredError(err: unknown): boolean {
  if (!isAPIError(err) || err.status !== 403) {
    return false;
  }
  const raw = normalizeApiMessage(err.serverMessage || err.message);
  return raw.startsWith(
    'To create a token you must be authenticated to scope "'
  );
}

/**
 * vercel/api's 400 for a `projectId` in a request that resolves to no team:
 * none was sent, and the token itself is not limited to one team.
 */
function isProjectTokenTeamRequiredError(err: unknown): boolean {
  if (!isAPIError(err) || err.status !== 400) {
    return false;
  }
  return (
    normalizeApiMessage(err.serverMessage || err.message) ===
    'Project-scoped tokens must be created within a team scope'
  );
}

function tokensAddRecoveryNext(
  client: Client,
  rerun: string,
  rerunWhen: string
): Array<{ command: string; when?: string }> {
  return [
    {
      command: openUrlInBrowserCommand(VERCEL_ACCOUNT_TOKENS_URL),
      when: 'Open the Vercel dashboard to create a classic personal access token',
    },
    {
      command: `export VERCEL_TOKEN='<class_access_token>'`,
      when: 'Paste your classic token from the dashboard (replace <class_access_token>); on Windows use set VERCEL_TOKEN=<class_access_token> in cmd or $env:VERCEL_TOKEN in PowerShell',
    },
    {
      command: rerun,
      when: rerunWhen,
    },
  ];
}

async function openTokensDashboardInBrowser(client: Client): Promise<void> {
  const isCursorAgent =
    client.agentName === KNOWN_AGENTS.CURSOR ||
    client.agentName === KNOWN_AGENTS.CURSOR_CLI;
  const shouldSkipBrowser = Boolean(process.env.CI) && !isCursorAgent;
  if (shouldSkipBrowser) {
    return;
  }
  try {
    const p = await open(VERCEL_ACCOUNT_TOKENS_URL);
    p?.on?.('error', () => {});
  } catch {
    // Browser open is best-effort; user can follow the printed URL.
  }
}

export default async function add(
  client: Client,
  argv: string[]
): Promise<number> {
  // The entry point reads everything after `--` as plain text. This command's
  // parser gets those arguments without the `--`, and reads them as options.
  // An option there (`--scope`, `--cwd`) would be accepted and not applied,
  // and the token could reach more than the run asked for.
  if (client.argv.slice(2).includes('--')) {
    return failBeforeRequest(
      client,
      AGENT_REASON.INVALID_ARGUMENTS,
      `Can't use "--" with ${getCommandNamePlain('tokens create')}. Options after "--" are not applied. Remove "--".`
    );
  }

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(addSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  const { args } = parsedArgs;
  const name = args[0]?.trim();
  if (!name) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'missing_arguments',
          message:
            'Token name is required. Example: `vercel tokens create "My token"`',
        },
        2
      );
    }
    output.error(
      'Token name is required. Example: `vercel tokens create "My token"`'
    );
    return 2;
  }
  if (args.length > 1) {
    output.error('Too many arguments. Pass a single token name.');
    return 2;
  }

  const validation = validateJsonOutput(parsedArgs.flags);
  if (!validation.valid) {
    output.error(validation.error);
    return 1;
  }
  const asJson = validation.jsonOutput;

  // An empty value, such as from an unset shell variable, must not create a
  // token with a wider scope than the run asked for.
  const projectId = parsedArgs.flags['--project'];
  if (typeof projectId === 'string' && projectId.trim() === '') {
    return failBeforeRequest(
      client,
      AGENT_REASON.MISSING_VALUE,
      "Can't create a token with an empty --project value. Pass a project ID, or remove --project."
    );
  }
  const emptyTeamOption = findEmptyTeamOption(client);
  if (emptyTeamOption) {
    return failBeforeRequest(
      client,
      AGENT_REASON.MISSING_VALUE,
      `Can't create a token with an empty ${emptyTeamOption} value. Pass a team, or remove ${emptyTeamOption}.`
    );
  }

  const pinned = await applyPinnedTeam(client);
  if (pinned.invalidOrgId !== undefined) {
    return failBeforeRequest(
      client,
      AGENT_REASON.SCOPE_NOT_ACCESSIBLE,
      `VERCEL_ORG_ID is set to "${remoteText(pinned.invalidOrgId)}", which isn't a team ID or your account ID. Use the team's ID, which starts with "team_", or pass --scope <team>.`,
      1
    );
  }
  const teamSource = pinned.source;
  const body: { name: string; projectId?: string } = { name };
  const forProject = typeof projectId === 'string';
  if (forProject) {
    body.projectId = projectId;
    // The API can take a project token's team from the token itself. So a
    // run that hasn't chosen a team (an agent that can't prompt) chooses one
    // here only if it can without asking, and otherwise sends none.
    await client.resolveCurrentTeam({ ask: false });
  }

  let result: CreateTokenResponse;
  try {
    result = await client.fetch<CreateTokenResponse>('/v3/user/tokens', {
      method: 'POST',
      body,
      teamOptional: forProject,
      // Never repeat a request that may have created a token.
      retry: { retries: 0 },
    });
    trackCreatedId(client, 'token', result.token?.id);
  } catch (err: unknown) {
    if (isClassicTokenRequiredForCreateError(err)) {
      await openTokensDashboardInBrowser(client);
      const rerun = getSanitizedRerunCommand(client);
      if (shouldEmitNonInteractiveCommandError(client)) {
        outputAgentError(
          client,
          {
            status: 'error',
            reason: AGENT_REASON.CLASSIC_TOKEN_REQUIRED,
            message:
              'Creating tokens requires a classic personal access token; OAuth login cannot create new tokens.',
            userActionRequired: true,
            verification_uri: VERCEL_ACCOUNT_TOKENS_URL,
            hint: CLASSIC_TOKEN_AGENT_HINT,
            next: tokensAddRecoveryNext(
              client,
              rerun,
              'Re-run after the token is set (or use --token <class_access_token> instead of export)'
            ),
          },
          1
        );
      }
      output.error(CLASSIC_TOKEN_GUIDANCE);
      return 1;
    }
    if (isTokenUserScopeRequiredError(err)) {
      await openTokensDashboardInBrowser(client);
      const rerun = getSanitizedRerunCommand(client);
      const apiMessage = normalizeApiMessage(
        isAPIError(err) ? err.serverMessage || err.message : String(err)
      );
      if (shouldEmitNonInteractiveCommandError(client)) {
        outputAgentError(
          client,
          {
            status: 'error',
            reason: AGENT_REASON.TOKEN_USER_SCOPE_REQUIRED,
            message: apiMessage,
            userActionRequired: true,
            verification_uri: VERCEL_ACCOUNT_TOKENS_URL,
            hint: USER_SCOPE_AGENT_HINT,
            next: tokensAddRecoveryNext(
              client,
              rerun,
              'Re-run with a classic token that has full user account scope (or pass --token <class_access_token>)'
            ),
          },
          1
        );
      }
      output.error(USER_SCOPE_GUIDANCE);
      output.error('');
      output.error(apiMessage);
      return 1;
    }
    // The API refuses this, not the CLI: a token that is scoped to one team
    // selects that team itself, and the CLI can't see a token's scopes.
    if (isProjectTokenTeamRequiredError(err)) {
      if (shouldEmitNonInteractiveCommandError(client)) {
        outputActionRequired(
          client,
          {
            status: 'action_required',
            reason: AGENT_REASON.MISSING_SCOPE,
            message: PROJECT_TOKEN_TEAM_REQUIRED,
            hint: PROJECT_TOKEN_TEAM_HINT,
            next: [
              {
                command: buildRerunWithTeamPlaceholder(client),
                when: 'Replace <TEAM> with the team that owns the project',
              },
            ],
          },
          2
        );
      }
      output.error(
        `${PROJECT_TOKEN_TEAM_REQUIRED}\n\n  Pass the team that owns the project:\n    ${getCommandNamePlain('tokens create <NAME> --project <PROJECT_ID> --scope <TEAM>')}\n  ${PROJECT_TOKEN_TEAM_HINT}`
      );
      return 2;
    }
    printError(err);
    return 1;
  }

  if (asJson) {
    client.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }

  output.success(
    'Token created. Save the value below — it will not be shown again.'
  );
  if (result.bearerToken) {
    if (process.env.GITHUB_ACTIONS === 'true') {
      client.stderr.write(`::add-mask::${result.bearerToken}\n`);
    }
    client.stdout.write(`${result.bearerToken}\n`);
  }
  if (result.token?.id) {
    output.log(`id: ${result.token.id}`);
  }
  const scope = describeTokenScope(result.token);
  if (scope) {
    output.log(
      teamSource
        ? `scope: ${scope} (team from ${teamSource})`
        : `scope: ${scope}`
    );
  }
  // The API sets an expiry itself for some teams, so the receipt shows it.
  const expiresAt = result.token?.expiresAt;
  const expiry = typeof expiresAt === 'number' ? new Date(expiresAt) : null;
  if (expiry && !Number.isNaN(expiry.getTime())) {
    output.log(`expires: ${expiry.toISOString()}`);
  }
  return 0;
}
