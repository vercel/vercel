import chalk from 'chalk';

import { getCommandName } from '../../util/pkg-name';
import { disconnectGitProvider } from '../../util/git/connect-git-provider';
import { getRepositoryName } from '../../util/git/connected-repository';
import { remoteText } from '../../util/output/remote-text';
import output from '../../output-manager';
import { disconnectSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { GitDisconnectTelemetryClient } from '../../util/telemetry/commands/git/disconnect';
import type Client from '../../util/client';
import { ensureLink } from '../../util/link/ensure-link';
import { requireApproval } from '../../util/approval';

export default async function disconnect(client: Client, argv: string[]) {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    disconnectSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { args, flags: opts } = parsedArgs;

  const telemetry = new GitDisconnectTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });
  telemetry.trackCliFlagConfirm(opts['--confirm']);
  telemetry.trackCliOptionConfirmName(opts['--confirm-name']);
  telemetry.trackCliFlagYes(opts['--yes']);
  telemetry.trackCliOptionProject(opts['--project']);

  if ('--confirm' in opts) {
    output.warn('`--confirm` is deprecated, please use `--yes` instead');
    opts['--yes'] = opts['--confirm'];
  }

  if (args.length !== 0) {
    output.error(
      `Invalid number of arguments. Usage: ${chalk.cyan(
        `${getCommandName('project disconnect')}`
      )}`
    );
    return 2;
  }

  // `--yes` still links an unlinked directory without asking, as before. It no
  // longer approves the disconnect for agents (see the approval below).
  const autoConfirm = Boolean(parsedArgs.flags['--yes']);
  const projectName = opts['--project'];
  // The link is found before anyone approves, so it reads files instead of
  // running a `git` from the checkout.
  client.filesystemOnlyRepoDiscovery = true;
  const linkedProject = await ensureLink('git', client, client.cwd, {
    autoConfirm,
    projectName,
    failIfNotFound: Boolean(projectName),
  });
  if (typeof linkedProject === 'number') {
    return linkedProject;
  }

  const { org, project } = linkedProject;
  client.config.currentTeam = org.type === 'team' ? org.id : undefined;

  if (project.link) {
    // Name the connected repository. It can be a different repository from
    // the one in the current directory. The name is remote text.
    const repoName = getRepositoryName(project.link);
    // `remoteText()` can leave nothing of a name. Then use general words.
    const connectedRepo = (repoName && remoteText(repoName)) || null;
    output.print(
      `Your Vercel project will no longer create deployments when you push to ${
        connectedRepo ?? 'the connected Git repository'
      }.\n`
    );
    const approval = await requireApproval(
      client,
      disconnectSubcommand.consequence,
      {
        kind: 'remove',
        // Reads as `Remove Git repository from project my-app?`: the project
        // is what the repository comes off, and it may come from the link.
        noun: 'Git repository from project',
        label: 'Project',
        target: project.name,
        team: org.slug || undefined,
        effects: [
          `Disconnects ${
            connectedRepo ?? 'the connected Git repository'
          } from project ${remoteText(project.name)}.`,
        ],
      },
      opts,
      {
        // What people and scripts got before: a question they could answer
        // by piping `y`, and exit 0 when they answer no.
        legacy: {
          stopExitCode: 1,
          stopStatus: false,
          declineExitCode: 0,
          pipedAnswer: true,
        },
      }
    );
    if (!approval.approved) {
      return approval.exitCode;
    }

    await disconnectGitProvider(client, org, project.id);
    output.log(
      `Disconnected ${
        connectedRepo ? chalk.cyan(connectedRepo) : 'the Git repository'
      }.`
    );
  } else {
    output.error(
      `No Git repository connected. Run ${getCommandName(
        'project connect'
      )} to connect one.`
    );
    return 1;
  }

  return 0;
}
