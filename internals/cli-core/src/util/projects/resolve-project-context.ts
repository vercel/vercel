import type Client from '../client';
import { omitGlobalFlagsFromArgs } from '../agent-output';
import { detectExplicitScope } from '../get-scope';
import { getLinkedProject, type ProjectLinkResultWithOrgId } from './link';
import { printProjectNotFoundError } from './project-not-found-error';

export interface ResolveProjectContextOptions {
  client: Client;
  cwd?: string;
  projectNameOrId?: string;
  projectAccountId?: string;
  commandName?: string | string[];
  /** Project selector flag name to emit in project-not-found retry commands (default: `--project`). */
  projectOptionName?: string;
  /** Fetches the project without fetching its owner; the org slug is empty. */
  skipOwnerLookup?: boolean;
  /**
   * Uses the owner's ID as its slug when the token can read the project but
   * not its team, such as an app token without `read:team`.
   */
  allowOwnerLookupFallback?: boolean;
  /**
   * Uses local link metadata when an app token can't read the linked project.
   */
  allowProjectLookupFallback?: boolean;
  quiet?: boolean;
  /** Keeps the project lookup URL out of the `--debug` output. */
  redactUrl?: boolean;
  /**
   * Controls who handles an unresolved explicit project. `report` emits the
   * standard project-not-found error; `return` leaves the result as
   * `not_linked` so the caller can provide its own output.
   *
   * @default 'report'
   */
  projectNotFoundHandling?: 'report' | 'return';
  /**
   * Resolves the project directory from declarative config only, so a JS/TS
   * config in the checkout is never compiled during discovery.
   */
  allowConfigExecution?: boolean;
}

function getInvokingCommandArgsFromArgv(argv: string[]): string[] {
  const args = omitGlobalFlagsFromArgs(argv.slice(2));
  const positionals: string[] = [];
  for (const arg of args) {
    if (arg.startsWith('-')) {
      break;
    }
    positionals.push(arg);
  }
  return positionals;
}

/**
 * Resolves project context without linking the directory or creating a project.
 */
export async function resolveProjectContext({
  client,
  cwd = client.cwd,
  projectNameOrId,
  projectAccountId,
  commandName = '',
  projectOptionName,
  projectNotFoundHandling = 'report',
  skipOwnerLookup,
  allowOwnerLookupFallback,
  allowProjectLookupFallback,
  quiet,
  redactUrl,
  allowConfigExecution,
}: ResolveProjectContextOptions): Promise<ProjectLinkResultWithOrgId> {
  const context = await getLinkedProject(client, {
    cwd,
    projectName: projectNameOrId,
    projectAccountId,
    projectNameIsExplicit: Boolean(projectNameOrId),
    scopeIsExplicit: detectExplicitScope(client),
    skipOwnerLookup,
    allowOwnerLookupFallback,
    allowProjectLookupFallback,
    quiet,
    redactUrl,
    allowConfigExecution,
  });

  if (
    context.status === 'not_linked' &&
    projectNameOrId &&
    projectNotFoundHandling === 'report'
  ) {
    await printProjectNotFoundError(
      client,
      projectNameOrId,
      commandName || getInvokingCommandArgsFromArgv(client.argv),
      context.orgId,
      { projectOptionName }
    );
    return { status: 'error', exitCode: 1, orgId: context.orgId };
  }

  return context;
}
