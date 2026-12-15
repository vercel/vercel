import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import stamp from '../../util/output/stamp';
import { deleteGroupSubcommand } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { parseArguments } from '../../util/get-args';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import type { MicrofrontendsGroupResponse } from './types';
import { fetchMicrofrontendsGroups } from './utils';
import {
  outputActionRequired,
  outputAgentError,
} from '../../util/agent-output';
import {
  AGENT_ACTION,
  AGENT_REASON,
  AGENT_STATUS,
} from '../../util/agent-output-constants';
import getScope from '../../util/get-scope';
import { getLinkedProject } from '../../util/projects/link';
import {
  buildApprovalCommand,
  effectsDigest,
  requireApproval,
  trackApprovalOutcome,
} from '../../util/approval';
import { remoteText } from '../../util/output/remote-text';
import type { MicrofrontendsTelemetryClient } from '../../util/telemetry/commands/microfrontends';

export default async function deleteGroup(
  client: Client,
  telemetry: MicrofrontendsTelemetryClient
): Promise<number> {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    deleteGroupSubcommand.options
  );
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  const { flags } = parsedArgs;
  const autoConfirm = !!flags['--yes'];
  const confirmName = flags['--confirm-name'] as string | undefined;
  const groupFlag = flags['--group'] as string | undefined;
  telemetry.trackCliOptionConfirmName(confirmName);
  telemetry.trackCliOptionEffectsDigest(
    flags['--effects-digest'] as string | undefined
  );
  telemetry.trackCliFlagYes(autoConfirm);
  // Agents and `--confirm-name` approve through the helper below. People and
  // scripts keep the prompts and stops they had before.
  const approvesByName = client.isAgent || confirmName !== undefined;

  // As before, a script without a confirmation stops before any lookup.
  if (client.nonInteractive && !approvesByName && !autoConfirm) {
    trackApprovalOutcome(client, deleteGroupSubcommand.consequence, 'stopped');
    outputActionRequired(
      client,
      {
        status: AGENT_STATUS.ACTION_REQUIRED,
        reason: AGENT_REASON.CONFIRMATION_REQUIRED,
        action: AGENT_ACTION.CONFIRMATION_REQUIRED,
        message:
          'Deleting a microfrontends group requires confirmation. Use --group and --confirm-name to confirm.',
        next: [
          {
            // `<GROUP>` stays bare, like `<TEAM>`, so the value pasted in
            // isn't wrapped in quotes.
            command: `${buildApprovalCommand(
              [
                ...client.argv,
                ...(groupFlag === undefined ? ['--group', '<GROUP>'] : []),
              ],
              [],
              undefined,
              ['<GROUP>']
            )} --confirm-name <GROUP>`,
            when: "to confirm deletion: replace <GROUP> with the group's name, or its ID if the name has spaces or symbols",
          },
        ],
      },
      1
    );
    return 1;
  }

  if (approvesByName) {
    // These runs look up the team before anyone approves, so finding a link
    // reads files instead of running a `git` from the checkout.
    client.filesystemOnlyRepoDiscovery = true;

    // The group pickers are for people. These runs name the group or stop.
    if (groupFlag === undefined) {
      const message =
        'Missing required option --group. Use --group to name the microfrontends group to delete.';
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.MISSING_ARGUMENTS,
          message,
          next: [
            {
              command: buildApprovalCommand(
                [...client.argv, '--group', '<GROUP>'],
                [],
                undefined,
                ['<GROUP>']
              ),
              when: "replace <GROUP> with the group's name, or its ID if the name has spaces or symbols",
            },
          ],
        },
        2
      );
      output.error(message);
      return 2;
    }
  }

  const { team } = await getScope(client);

  if (!team) {
    output.error('Microfrontends are only available for teams.');
    return 1;
  }

  const groupsResponse = await fetchMicrofrontendsGroups(client, team.id);

  const { groups } = groupsResponse;

  if (groups.length === 0) {
    output.error('No microfrontends groups exist. There is nothing to delete.');
    return 1;
  }

  // The pickers need a person at a terminal, so a non-interactive run (such
  // as `--yes` on a TTY) names the group too.
  if ((!client.stdin.isTTY || client.nonInteractive) && !groupFlag) {
    output.error(
      'Missing required option --group. Use --group to specify the microfrontends group, or run interactively.'
    );
    return 2;
  }

  let selectedGroup: MicrofrontendsGroupResponse;
  if (groupFlag) {
    const found = groups.find(
      g => g.group.name === groupFlag || g.group.id === groupFlag
    );
    if (!found) {
      output.error(`Microfrontends group "${groupFlag}" not found.`);
      return 1;
    }
    selectedGroup = found;
  } else {
    // If the linked project is the default app for a group, suggest that group first
    const link = await getLinkedProject(client, { cwd: client.cwd });
    const linkedProject = link.status === 'linked' ? link.project : undefined;
    const linkedGroup = linkedProject
      ? groups.find(g =>
          g.projects.some(
            p => p.id === linkedProject.id && p.microfrontends?.isDefaultApp
          )
        )
      : undefined;

    if (linkedGroup && client.stdin.isTTY) {
      const useLinkedGroup = await client.input.confirm(
        `Delete microfrontends group "${linkedGroup.group.name}" (linked to ${chalk.bold(linkedProject!.name)})?`,
        true
      );
      if (useLinkedGroup) {
        selectedGroup = linkedGroup;
      } else if (groups.length === 1) {
        output.log('Aborted.');
        return 0;
      } else {
        const remaining = groups.filter(
          g => g.group.id !== linkedGroup.group.id
        );
        const groupId = await client.input.select({
          message: 'Select a microfrontends group to delete:',
          choices: remaining.map(g => ({
            name: g.group.name,
            value: g.group.id,
          })),
        });
        selectedGroup = groups.find(g => g.group.id === groupId)!;
      }
    } else {
      const groupId = await client.input.select({
        message: 'Select a microfrontends group to delete:',
        choices: groups.map(g => ({
          name: g.group.name,
          value: g.group.id,
        })),
      });
      selectedGroup = groups.find(g => g.group.id === groupId)!;
    }
  }

  const groupName = selectedGroup.group.name;
  const projectCount = selectedGroup.projects.length;

  // A group's name is free-form, so an approval names the group by its ID
  // unless the name is one plain word.
  const plainName = /^[A-Za-z0-9._-]+$/.test(groupName);
  const approve = () =>
    requireApproval(
      client,
      deleteGroupSubcommand.consequence,
      {
        kind: 'delete',
        noun: 'microfrontends group',
        ...(!plainName && { identifier: 'ID' }),
        target: plainName ? groupName : selectedGroup.group.id,
        team: team.slug,
        effects: [
          `Deletes the microfrontends group ${remoteText(groupName)} and all of its settings.`,
          ...(projectCount > 0
            ? [
                `Removes ${projectCount} project${projectCount > 1 ? 's' : ''} from the group.`,
              ]
            : []),
        ],
        // An agent's approval can't delete another group created under the
        // same name since the preview.
        digest: effectsDigest({ id: selectedGroup.group.id }),
      },
      flags,
      {
        legacy: {
          stopExitCode: 1,
          stopStatus: 'action_required',
          declineExitCode: 0,
        },
        // The next step names the group the way the approval does, so a
        // free-form name isn't repeated in it.
        ...(!plainName && {
          argv: withGroupId(client.argv, selectedGroup.group.id),
        }),
      }
    );

  if (approvesByName) {
    const approval = await approve();
    if (!approval.approved) {
      return approval.exitCode;
    }
    return deleteSelectedGroup(client, team.id, selectedGroup);
  }

  output.log('');
  output.log(
    `This will delete the microfrontends group ${chalk.bold(groupName)} and all of its settings.`
  );
  if (projectCount > 0) {
    output.log(
      `${projectCount} project${projectCount > 1 ? 's' : ''} will be removed from the group.`
    );
  }
  output.log(chalk.red('This action is not reversible.'));
  output.log('');

  if (autoConfirm) {
    // `--yes` still works for people and scripts, with a deprecation warning.
    const approval = await approve();
    if (!approval.approved) {
      return approval.exitCode;
    }
  } else {
    // People type the name, as before. The helper's typed-name prompt doesn't
    // re-ask until it matches, so this one stays, and its outcome is recorded
    // here.
    if (!client.stdin.isTTY) {
      trackApprovalOutcome(
        client,
        deleteGroupSubcommand.consequence,
        'stopped'
      );
      output.error(
        'This command must be run interactively to confirm deletion.'
      );
      return 1;
    }

    const typedName = await client.input.text({
      message: `Type ${chalk.bold(groupName)} to confirm deletion:`,
      validate: (val: string) => {
        if (val !== groupName) {
          return `You must type "${groupName}" to confirm.`;
        }
        return true;
      },
    });

    if (typedName !== groupName) {
      trackApprovalOutcome(
        client,
        deleteGroupSubcommand.consequence,
        'declined'
      );
      output.log('Aborted.');
      return 0;
    }
    trackApprovalOutcome(client, deleteGroupSubcommand.consequence, 'prompt');
  }

  return deleteSelectedGroup(client, team.id, selectedGroup);
}

async function deleteSelectedGroup(
  client: Client,
  teamId: string,
  selectedGroup: MicrofrontendsGroupResponse
): Promise<number> {
  const groupName = selectedGroup.group.name;
  const deleteStamp = stamp();
  output.spinner('Deleting microfrontends group…');

  try {
    await client.fetch(
      `/v2/teams/${teamId}/microfrontends/${selectedGroup.group.id}?teamId=${teamId}`,
      {
        method: 'DELETE',
      }
    );
  } catch (error: unknown) {
    output.stopSpinner();
    if (isAPIError(error) && error.status === 403) {
      output.error(
        'You must be an Owner to create or modify microfrontends groups.'
      );
      return 1;
    }
    printError(error);
    return 1;
  }

  output.stopSpinner();

  output.success(
    `Microfrontends group "${groupName}" deleted ${chalk.gray(deleteStamp())}`
  );

  return 0;
}

/** `argv` with its `--group` value replaced by the group's ID. */
function withGroupId(argv: string[], groupId: string): string[] {
  return argv.map((arg, i) => {
    if (arg.startsWith('--group=')) return `--group=${groupId}`;
    if (argv[i - 1] === '--group') return groupId;
    return arg;
  });
}
