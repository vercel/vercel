import type Client from '../../util/client';
import getScope, { detectExplicitScope } from '../../util/get-scope';
import { remoteText } from '../../util/output/remote-text';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { ProjectNotFound, isAPIError } from '../../util/errors-ts';
import { getLinkedProject } from '../../util/projects/link';
import { outputError } from '../../util/command-validation';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';

export function emitAlertsScopeError(
  client: Client,
  jsonOutput: boolean,
  code: string,
  message: string,
  agent: {
    reason: string;
    hint?: string;
    next?: Array<{ command: string; when?: string }>;
  }
): number {
  outputAgentError(
    client,
    {
      status: 'error',
      reason: agent.reason,
      message,
      hint: agent.hint,
      next: agent.next,
    },
    1
  );
  return outputError(client, jsonOutput, code, message);
}

export interface AlertsScope {
  teamId: string;
  projectId?: string;
  projectName?: string;
}

export async function resolveAlertsScope(
  client: Client,
  opts: {
    project?: string;
    all?: boolean;
    jsonOutput: boolean;
    command?: string;
    /**
     * Alerts commands refuse to widen a linked-project view to another team.
     * `monitors ls` predates this and lets an explicit `--scope` list another
     * team's monitors, so only alerts callers set it.
     */
    enforceSelectedTeam?: boolean;
  }
): Promise<AlertsScope | number> {
  const command = opts.command ?? 'alerts';
  const projectCommand = `${command} --project <name_or_id>`;
  const allCommand = `${command} --all`;

  if (opts.all || opts.project) {
    const { team } = await getScope(client);
    if (!team) {
      const msg =
        'No team context found. Run `vercel switch` to select a team, or use `vercel link` in a project directory.';
      return emitAlertsScopeError(client, opts.jsonOutput, 'NO_TEAM', msg, {
        reason: AGENT_REASON.MISSING_SCOPE,
        hint: 'Select a team scope before using --project or --all with alerts.',
        next: [
          {
            command: buildCommandWithGlobalFlags(client.argv, 'whoami'),
            when: 'See current user and team',
          },
          {
            command: buildCommandWithGlobalFlags(client.argv, 'teams switch'),
            when: 'Switch to a team that owns the project',
          },
        ],
      });
    }

    if (opts.all) {
      return {
        teamId: team.id,
      };
    }

    let projectResult: Awaited<ReturnType<typeof getProjectByNameOrId>>;
    try {
      projectResult = await getProjectByNameOrId(
        client,
        opts.project!,
        team.id
      );
    } catch (err) {
      if (isAPIError(err)) {
        const msg =
          err.status === 403
            ? `You do not have permission to access project "${remoteText(opts.project!)}" in team "${remoteText(team.slug)}".`
            : 'Could not resolve the alerts project. Re-run with --debug for details.';
        const reason =
          err.status === 401
            ? 'not_authorized'
            : err.status === 403
              ? 'forbidden'
              : AGENT_REASON.API_ERROR;
        return emitAlertsScopeError(
          client,
          opts.jsonOutput,
          err.code || 'API_ERROR',
          msg,
          {
            reason,
            next: [
              {
                command: buildCommandWithGlobalFlags(
                  client.argv,
                  projectCommand
                ),
                when: 'Retry with a project you can access (replace <name_or_id>)',
              },
            ],
          }
        );
      }
      throw err;
    }

    if (projectResult instanceof ProjectNotFound) {
      const msg = `Project "${remoteText(opts.project!)}" was not found in team "${remoteText(team.slug)}".`;
      return emitAlertsScopeError(
        client,
        opts.jsonOutput,
        'PROJECT_NOT_FOUND',
        msg,
        {
          reason: AGENT_REASON.NOT_FOUND,
          next: [
            {
              command: buildCommandWithGlobalFlags(client.argv, projectCommand),
              when: 'Retry with a valid project (replace <name_or_id>)',
            },
          ],
        }
      );
    }

    return {
      teamId: team.id,
      projectId: projectResult.id,
      projectName: projectResult.name,
    };
  }

  const linkedProject = await getLinkedProject(client);
  if (linkedProject.status === 'error') {
    return linkedProject.exitCode;
  }

  if (linkedProject.status === 'not_linked') {
    const msg =
      'No linked project found. Run `vercel link` to link a project, or use --project <name> or --all.';
    return emitAlertsScopeError(client, opts.jsonOutput, 'NOT_LINKED', msg, {
      reason: AGENT_REASON.NOT_LINKED,
      hint: 'Agents should pass --project or --all when no .vercel link exists in --cwd.',
      next: [
        {
          command: buildCommandWithGlobalFlags(client.argv, 'link'),
          when: 'Link this directory to a Vercel project',
        },
        {
          command: buildCommandWithGlobalFlags(client.argv, projectCommand),
          when: 'Retry with an explicit project (replace <name_or_id>)',
        },
        {
          command: buildCommandWithGlobalFlags(client.argv, allCommand),
          when: 'Use team-wide scope without a linked project',
        },
      ],
    });
  }

  // Selecting a team does not opt into a team-wide list. Keep the linked
  // project when it belongs to that team, and refuse a cross-team mismatch
  // rather than silently widening the query or ignoring the selected team.
  // Alerts callers only: monitors keeps its explicit-scope precedence.
  if (opts.enforceSelectedTeam && detectExplicitScope(client)) {
    const { team } = await getScope(client);
    if (!team || team.id !== linkedProject.org.id) {
      return emitAlertsScopeError(
        client,
        opts.jsonOutput,
        'INVALID_ARGUMENTS',
        'The linked project does not belong to the selected team. Use --project <name_or_id> to select a project in that team, or --all for team-wide results.',
        {
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          next: [
            {
              command: buildCommandWithGlobalFlags(client.argv, projectCommand),
              when: 'Select a project in the selected team',
            },
            {
              command: buildCommandWithGlobalFlags(client.argv, allCommand),
              when: 'Explicitly request team-wide results',
            },
          ],
        }
      );
    }
  }

  return scopeFromLinkedProject(linkedProject);
}

export function scopeFromLinkedProject(linkedProject: {
  org: { id: string };
  project: { id: string; name: string };
}): AlertsScope {
  return {
    teamId: linkedProject.org.id,
    projectId: linkedProject.project.id,
    projectName: linkedProject.project.name,
  };
}
