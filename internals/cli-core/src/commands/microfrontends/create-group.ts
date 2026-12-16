import { writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { join } from 'path';
import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import stamp from '../../util/output/stamp';
import { createGroupSubcommand } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { parseArguments } from '../../util/get-args';
import { printError } from '../../util/error';
import getProjectByIdOrName from '../../util/projects/get-project-by-id-or-name';
import { isAPIError, ProjectNotFound } from '../../util/errors-ts';
import { getTeamBillingUrl } from '../../util/billing-url';
import type { Project } from '@vercel-internals/types';
import type { MicrofrontendsGroupResponse } from './types';
import {
  fetchMicrofrontendsGroups,
  validateDefaultRoute,
  validateRoutingPath,
} from './utils';
import { outputAgentError } from '../../util/agent-output';
import { getGlobalFlagsFromArgs } from '../../util/arg-common';
import { getCommandNamePlain } from '../../util/pkg-name';
import getScope from '../../util/get-scope';
import { getLinkedProject } from '../../util/projects/link';
import { trackCreatedId } from '../../util/telemetry/created-id';
import {
  MicrofrontendsBillingTelemetryClient,
  getMicrofrontendsBillingTier,
} from '../../util/telemetry/commands/microfrontends/billing';

const MAX_GROUP_NAME_LENGTH = 48;

export default async function createGroup(client: Client): Promise<number> {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    createGroupSubcommand.options
  );
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  const { team } = await getScope(client);

  if (!team) {
    output.error('Microfrontends are only available for teams.');
    return 1;
  }

  const teamSlug = team.slug;
  const telemetry = new MicrofrontendsBillingTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  output.log(
    'A microfrontends group allows multiple projects to be composed into one application with a seamless user experience.'
  );
  output.log(
    `Creating a new microfrontends group for team ${chalk.bold(teamSlug)}.`
  );
  output.log('');

  const groupsResponse = await fetchMicrofrontendsGroups(client, team.id);

  const { groups, maxMicrofrontendsGroupsPerTeam, maxMicrofrontendsPerGroup } =
    groupsResponse;

  const plan = team.billing.plan;
  const isProTrialPlan =
    team.billing.plan === 'pro' && team.billing.status === 'trialing';
  const isLimitedPlan = isProTrialPlan || plan === 'hobby';

  if (groups.length >= maxMicrofrontendsGroupsPerTeam) {
    if (isLimitedPlan) {
      const planName = isProTrialPlan ? 'Pro Trial' : 'Hobby';
      const url = getTeamBillingUrl(teamSlug);
      output.log(
        `You've reached the microfrontends group limit for ${planName}. Upgrade to Pro to create more groups.`
      );
      output.log(`Upgrade: ${output.link(url, url, { fallback: false })}`);
      telemetry.trackResult('create-group', 'upgrade_required');
      return 1;
    }
    output.error(
      `Maximum number of microfrontends groups (${maxMicrofrontendsGroupsPerTeam}) reached.`
    );
    return 1;
  }

  const existingMfeProjectCount = groups.reduce(
    (count, g) => count + g.projects.length,
    0
  );
  const freeProjects = 2;

  // A new group requires at least 1 project, so check early before prompting
  if (isLimitedPlan && existingMfeProjectCount + 1 > freeProjects) {
    const planName = isProTrialPlan ? 'Pro Trial' : 'Hobby';
    const url = `https://vercel.com/${teamSlug}/~/settings/billing`;
    output.log(
      `You've reached the microfrontends project limit for ${planName}. Upgrade to Pro to add more projects.`
    );
    output.log(`Upgrade: ${output.link(url, url, { fallback: false })}`);
    telemetry.trackBillable('blocked');
    telemetry.trackResult('create-group', 'upgrade_required');
    return 1;
  }

  const nameFlag = parsedArgs.flags['--name'] as string | undefined;
  const projectFlags = parsedArgs.flags['--project'] as string[] | undefined;
  const defaultAppFlag = parsedArgs.flags['--default-app'] as
    | string
    | undefined;
  const defaultRouteFlag = parsedArgs.flags['--default-route'] as
    | string
    | undefined;
  const projectDefaultRouteFlags = parsedArgs.flags[
    '--project-default-route'
  ] as string[] | undefined;
  const autoConfirm = !!parsedArgs.flags['--yes'];
  const isNonInteractive =
    client.nonInteractive || client.argv.includes('--non-interactive');

  if (isNonInteractive) {
    if (!nameFlag) {
      output.error(
        'Missing required option --name. Use --name in non-interactive mode.'
      );
      return 2;
    }

    if (!projectFlags || projectFlags.length === 0) {
      output.error(
        'Missing required option --project. Use --project in non-interactive mode.'
      );
      return 2;
    }

    if (projectFlags.length > 1 && !defaultAppFlag) {
      output.error(
        'Missing required option --default-app when using multiple --project values in non-interactive mode.'
      );
      return 2;
    }
  }

  // Block agents when adding projects would incur billing charges beyond the free tier.
  const projectsToAddCount = projectFlags?.length ?? 1;
  const wouldAffectBilling =
    existingMfeProjectCount + projectsToAddCount > freeProjects;
  if (wouldAffectBilling) {
    const trackRequiresInteractive = () => {
      telemetry.trackBillable(
        getMicrofrontendsBillingTier({
          totalAfter: existingMfeProjectCount + projectsToAddCount,
          freeProjects,
          isLimitedPlan,
        })
      );
      telemetry.trackResult('create-group', 'requires_interactive');
    };
    if (isNonInteractive) {
      const flags = getGlobalFlagsFromArgs(client.argv.slice(2));
      const interactiveCmd = getCommandNamePlain(
        `microfrontends create-group ${flags.filter(f => f !== '--non-interactive').join(' ')}`.trim()
      );
      // Before outputAgentError, which exits the process.
      trackRequiresInteractive();
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'purchase_requires_user',
          message:
            'Creating a microfrontends group affects billing and cannot be performed non-interactively. ' +
            'Agents must not make billing changes on behalf of a user. ' +
            'The user must run this command interactively in a terminal to review billing details and confirm, ' +
            'or complete the action in the Vercel dashboard.',
          next: [
            {
              command: interactiveCmd,
              when: 'user runs this command interactively (remove --non-interactive)',
            },
          ],
        },
        1
      );
      return 1;
    }

    if (!client.stdin.isTTY) {
      output.error(
        'This command must be run interactively because it affects billing.'
      );
      trackRequiresInteractive();
      return 1;
    }
  }

  let groupName: string;
  if (nameFlag) {
    const validation = validateGroupName(nameFlag, groups);
    if (validation !== true) {
      output.error(validation);
      return 1;
    }
    groupName = nameFlag;
  } else {
    groupName = await client.input.text({
      message: 'Group name:',
      validate: (val: string) => validateGroupName(val, groups),
    });
  }

  let selectedProjects: Project[];
  if (projectFlags) {
    selectedProjects = [];
    for (const name of projectFlags) {
      try {
        const project = await getProjectByIdOrName(client, name, team.id);
        if (project instanceof ProjectNotFound) {
          output.error(`Project "${name}" not found.`);
          return 1;
        }
        selectedProjects.push(project);
      } catch {
        output.error(`Project "${name}" not found.`);
        return 1;
      }
    }
  } else {
    output.spinner('Fetching projects…');
    const firstPage = await client.fetch<{
      projects: Project[];
      pagination: { count: number; next: number | null };
    }>(`/v9/projects?limit=100&teamId=${team.id}`, { method: 'GET' });
    output.stopSpinner();

    const allProjects = firstPage.projects;
    const hasMoreProjects = firstPage.pagination.next !== null;
    const availableProjects = allProjects.filter(
      p => !isProjectInMicrofrontendsGroup(p, groups)
    );

    selectedProjects = [];
    let addMore = true;
    while (addMore) {
      let project: Project | undefined;

      if (hasMoreProjects) {
        await client.input.text({
          message:
            selectedProjects.length === 0
              ? 'Type a project name to add:'
              : 'Type another project name to add:',
          validate: async val => {
            if (!val) {
              return 'Project name cannot be empty';
            }
            const result = await getProjectByIdOrName(client, val, team.id);
            if (result instanceof ProjectNotFound) {
              return 'Project not found';
            }
            if (isProjectInMicrofrontendsGroup(result, groups)) {
              return `Project "${val}" is already in a microfrontends group`;
            }
            if (selectedProjects.some(s => s.id === result.id)) {
              return `Project "${val}" is already selected`;
            }
            project = result;
            return true;
          },
        });
      } else {
        if (availableProjects.length === 0) {
          if (selectedProjects.length === 0) {
            output.error(
              'No available projects. All projects are already in a microfrontends group.'
            );
            return 1;
          }
          break;
        }

        const remaining = availableProjects.filter(
          p => !selectedProjects.some(s => s.id === p.id)
        );
        if (remaining.length === 0) {
          break;
        }

        const projectId = await client.input.select({
          message:
            selectedProjects.length === 0
              ? 'Select a project to add:'
              : 'Select another project to add:',
          choices: remaining.map(p => ({ name: p.name, value: p.id })),
        });
        project = availableProjects.find(p => p.id === projectId);
      }

      if (project) {
        selectedProjects.push(project);
      }

      addMore = await client.input.confirm('Add another project?', false);
    }

    if (selectedProjects.length === 0) {
      output.error('At least one project must be selected.');
      return 1;
    }
  }

  if (selectedProjects.length > maxMicrofrontendsPerGroup) {
    output.error(
      `Cannot add more than ${maxMicrofrontendsPerGroup} projects to a group.`
    );
    return 1;
  }

  let defaultApp: Project;
  if (defaultAppFlag) {
    const found = selectedProjects.find(p => p.name === defaultAppFlag);
    if (!found) {
      output.error(
        `Default app "${defaultAppFlag}" must be one of the selected projects.`
      );
      return 2;
    }
    defaultApp = found;
  } else if (selectedProjects.length === 1) {
    defaultApp = selectedProjects[0];
  } else {
    const defaultAppId = await client.input.select({
      message: 'Select the default application:',
      choices: selectedProjects.map(p => ({ name: p.name, value: p.id })),
    });
    defaultApp = selectedProjects.find(p => p.id === defaultAppId)!;
  }

  let defaultRoute: string;
  if (defaultRouteFlag) {
    const validation = validateDefaultRoute(defaultRouteFlag);
    if (validation !== true) {
      output.error(validation);
      return 1;
    }
    defaultRoute = defaultRouteFlag;
  } else {
    defaultRoute = '/';
  }

  const otherProjects = selectedProjects.filter(p => p.id !== defaultApp.id);
  const parsedProjectDefaultRoutes = parseProjectDefaultRouteFlags(
    projectDefaultRouteFlags,
    selectedProjects,
    defaultApp
  );
  if (typeof parsedProjectDefaultRoutes === 'string') {
    output.error(parsedProjectDefaultRoutes);
    return 1;
  }
  const otherApplications: { projectId: string; defaultRoute: string }[] = [];

  for (const project of otherProjects) {
    const routeFromFlag = parsedProjectDefaultRoutes.get(project.id);
    let route: string;
    if (routeFromFlag) {
      route = routeFromFlag;
    } else if (isNonInteractive) {
      output.error(
        `Missing required option --project-default-route for "${project.name}". Use --project-default-route=${project.name}=/<path> in non-interactive mode.`
      );
      return 2;
    } else {
      route = await client.input.text({
        message: `Default route for "${project.name}":`,
        validate: validateDefaultRoute,
      });
    }
    otherApplications.push({ projectId: project.id, defaultRoute: route });
  }

  const newProjectCount = selectedProjects.length;
  const totalAfter = existingMfeProjectCount + newProjectCount;
  telemetry.trackBillable(
    getMicrofrontendsBillingTier({ totalAfter, freeProjects, isLimitedPlan })
  );

  output.log('');
  output.log(chalk.bold('Billing'));
  output.log(`  ${chalk.bold('Team:')}     ${teamSlug}`);
  output.log(
    `  ${chalk.bold('Adding:')}   ${newProjectCount} microfrontends project${newProjectCount > 1 ? 's' : ''}`
  );

  let projectFee: string;
  if (totalAfter <= freeProjects) {
    projectFee = chalk.green('Free') + ` (first ${freeProjects} included)`;
  } else if (existingMfeProjectCount >= freeProjects) {
    projectFee =
      chalk.yellow(`$250.00/month x ${newProjectCount}`) +
      ` project${newProjectCount > 1 ? 's' : ''}`;
  } else {
    const freeRemaining = freeProjects - existingMfeProjectCount;
    const paidProjects = newProjectCount - freeRemaining;
    projectFee =
      chalk.green(`${freeRemaining} free`) +
      ', ' +
      chalk.yellow(`$250.00/month x ${paidProjects}`);
  }
  output.log(`  ${chalk.bold('Project fee:')}  ${projectFee}`);
  output.log(
    `  ${chalk.bold('Request fee:')}  ${chalk.yellow('$2.00')} per million microfrontends routed requests`
  );
  output.log('');
  if (totalAfter <= freeProjects) {
    output.log(
      `This group is within the free tier, so no project fee will be charged to ${chalk.bold(teamSlug)}'s bill. Request fees still apply for microfrontends routed requests.`
    );
  } else {
    const newPaidProjects = Math.min(
      newProjectCount,
      totalAfter - freeProjects
    );
    output.log(
      `By proceeding, ${chalk.bold(teamSlug)} will be charged for ${newPaidProjects} additional paid project${newPaidProjects > 1 ? 's' : ''} on the team's monthly bill.`
    );
  }
  output.log('');

  if (!autoConfirm && !client.stdin.isTTY) {
    output.error(
      'Confirmation required. Use --yes to confirm group creation in non-interactive mode.'
    );
    return 1;
  }
  const confirmed =
    autoConfirm ||
    (await client.input.confirm('Create microfrontends group?', true));
  if (!confirmed) {
    output.log('Aborted.');
    telemetry.trackResult('create-group', 'declined');
    return 0;
  }

  const createStamp = stamp();
  output.spinner('Creating microfrontends group…');

  try {
    const created = await client.fetch<{
      newMicrofrontendsGroup?: { id?: string };
    }>(`/v1/microfrontends/group?teamId=${team.id}`, {
      method: 'POST',
      body: {
        groupName,
        defaultApp: {
          projectId: defaultApp.id,
          defaultRoute,
        },
        otherApplications,
      },
    });
    trackCreatedId(
      client,
      'microfrontends-group',
      created?.newMicrofrontendsGroup?.id
    );
    telemetry.trackResult('create-group', 'created');
  } catch (error: unknown) {
    output.stopSpinner();
    telemetry.trackResult('create-group', 'failed');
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

  const settingsUrl = `https://vercel.com/${teamSlug}/${defaultApp.name}/settings/microfrontends`;
  output.success(
    `Microfrontends group "${groupName}" created ${chalk.gray(createStamp())}`
  );
  output.log(
    `View microfrontends group: ${output.link(settingsUrl, settingsUrl, { fallback: false })}`
  );

  // If the default app is the linked project, offer to create microfrontends.json
  const link = await getLinkedProject(client, { cwd: client.cwd });
  const linkedProject = link.status === 'linked' ? link.project : undefined;
  if (linkedProject && linkedProject.id === defaultApp.id) {
    const repoRoot = link.status === 'linked' ? link.repoRoot : undefined;
    const projectDir = repoRoot
      ? join(repoRoot, linkedProject.rootDirectory || '')
      : client.cwd;
    const configPath = join(projectDir, 'microfrontends.json');
    if (!existsSync(configPath)) {
      output.log('');
      output.log(
        `No changes to production traffic will take effect until a ${chalk.bold('microfrontends.json')} is added to the default app. This configuration file specifies the path routing for the microfrontends group.`
      );
      const shouldCreate =
        client.stdin.isTTY &&
        !isNonInteractive &&
        (await client.input.confirm('Create a microfrontends.json now?', true));
      if (shouldCreate) {
        const routingPaths: Record<string, string[]> = {};
        for (const project of otherProjects) {
          output.log(
            `Enter routing paths for ${chalk.bold(project.name)} (comma-separated, e.g. /docs, /docs/*)`
          );
          const pathsInput = await client.input.text({
            message: `Paths for ${project.name}:`,
            validate: (val: string) => {
              if (!val.trim()) {
                return 'At least one path is required';
              }
              const paths = val.split(',').map(p => p.trim());
              for (const p of paths) {
                const result = validateRoutingPath(p);
                if (result !== true) {
                  return `Invalid path "${p}": ${result}`;
                }
              }
              return true;
            },
          });
          routingPaths[project.name] = pathsInput.split(',').map(p => p.trim());
        }

        const productionAlias = defaultApp.targets?.production?.alias?.[0];
        const config = generateMicrofrontendsConfig(
          defaultApp.name,
          routingPaths,
          productionAlias
        );

        await writeFile(configPath, config + '\n', 'utf-8');
        output.success(`Created ${chalk.bold('microfrontends.json')}`);
        output.log(
          'Create a preview deployment to test microfrontends before deploying to production.'
        );
      }
    }
  } else {
    output.log(
      `Next step: Add a ${chalk.bold('microfrontends.json')} to your default app. See ${output.link('https://vercel.com/docs/microfrontends/path-routing', 'https://vercel.com/docs/microfrontends/path-routing', { fallback: false })}`
    );
  }

  return 0;
}

function generateMicrofrontendsConfig(
  defaultAppName: string,
  routingPaths: Record<string, string[]>,
  productionAlias?: string
): string {
  const fallback = productionAlias || '...your-production-domain.vercel.app';
  const applications: Record<string, unknown> = {
    [defaultAppName]: {
      development: {
        fallback,
      },
    },
  };
  for (const [name, paths] of Object.entries(routingPaths)) {
    applications[name] = {
      routing: [{ paths }],
    };
  }
  return JSON.stringify(
    { $schema: 'https://openapi.vercel.sh/microfrontends.json', applications },
    null,
    2
  );
}

function validateGroupName(
  name: string,
  existingGroups: MicrofrontendsGroupResponse[]
): true | string {
  if (!name || name.trim().length === 0) {
    return 'Group name cannot be empty.';
  }
  if (name.length > MAX_GROUP_NAME_LENGTH) {
    return `Group name must be ${MAX_GROUP_NAME_LENGTH} characters or less.`;
  }
  if (existingGroups.some(g => g.group.name === name)) {
    return `A group named "${name}" already exists.`;
  }
  return true;
}

function isProjectInMicrofrontendsGroup(
  project: Project,
  groups: MicrofrontendsGroupResponse[]
): boolean {
  return groups.some(g => g.projects.some(p => p.id === project.id));
}

function parseProjectDefaultRouteFlags(
  projectDefaultRouteFlags: string[] | undefined,
  selectedProjects: Project[],
  defaultApp: Project
): Map<string, string> | string {
  const routeByProjectId = new Map<string, string>();
  if (!projectDefaultRouteFlags || projectDefaultRouteFlags.length === 0) {
    return routeByProjectId;
  }

  for (const entry of projectDefaultRouteFlags) {
    const separatorIndex = entry.indexOf('=');
    if (separatorIndex <= 0 || separatorIndex === entry.length - 1) {
      return `Invalid --project-default-route value "${entry}". Use "<project>=<route>", for example "docs=/docs".`;
    }

    const projectIdentifier = entry.slice(0, separatorIndex).trim();
    const route = entry.slice(separatorIndex + 1).trim();
    if (!projectIdentifier || !route) {
      return `Invalid --project-default-route value "${entry}". Use "<project>=<route>", for example "docs=/docs".`;
    }

    const project = selectedProjects.find(
      p => p.name === projectIdentifier || p.id === projectIdentifier
    );
    if (!project) {
      return `Invalid --project-default-route value "${entry}". Project "${projectIdentifier}" is not one of the selected projects.`;
    }

    if (project.id === defaultApp.id) {
      return `Invalid --project-default-route value "${entry}". Use --default-route for the default app "${defaultApp.name}".`;
    }

    const routeValidation = validateDefaultRoute(route);
    if (routeValidation !== true) {
      return `Invalid --project-default-route value "${entry}": ${routeValidation}`;
    }

    if (routeByProjectId.has(project.id)) {
      return `Duplicate --project-default-route for project "${project.name}".`;
    }

    routeByProjectId.set(project.id, route);
  }

  return routeByProjectId;
}
