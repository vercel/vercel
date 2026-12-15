import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { printError } from '../../util/error';
import { dangerouslyDeleteSubcommand } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import output from '../../output-manager';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import { emoji, prependEmoji } from '../../util/emoji';
import { CacheDangerouslyDeleteTelemetryClient } from '../../util/telemetry/commands/cache/dangerously-delete';
import plural from 'pluralize';
import { effectsDigest, requireApproval } from '../../util/approval';

export default async function dangerouslyDelete(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new CacheDangerouslyDeleteTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    dangerouslyDeleteSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const projectName = parsedArgs.flags['--project'];
  telemetry.trackCliOptionProject(projectName);

  // The project is found before anyone approves the delete, so it reads the
  // link from files instead of running a `git` from the checkout.
  client.filesystemOnlyRepoDiscovery = true;
  const link = await resolveProjectContext({
    client,
    projectNameOrId: projectName,
  });

  if (link.status === 'not_linked') {
    output.error(
      'No project linked. Run `vercel link` to link a project to this directory.'
    );
    return 1;
  }

  if (link.status === 'error') {
    return link.exitCode;
  }

  const { project, org } = link;
  client.config.currentTeam = org.type === 'team' ? org.id : undefined;
  const yes = Boolean(parsedArgs.flags['--yes']);
  const tag = parsedArgs.flags['--tag'];
  const srcimg = parsedArgs.flags['--srcimg'];
  const revalidate = parsedArgs.flags['--revalidation-deadline-seconds'];
  telemetry.trackCliFlagYes(yes);
  telemetry.trackCliOptionConfirmName(parsedArgs.flags['--confirm-name']);
  telemetry.trackCliOptionEffectsDigest(parsedArgs.flags['--effects-digest']);
  telemetry.trackCliOptionTag(tag);
  telemetry.trackCliOptionSrcimg(srcimg);
  telemetry.trackCliOptionRevalidationDeadlineSeconds(revalidate);

  if (tag && srcimg) {
    output.error(`Cannot use both --tag and --srcimg options`);
    return 2;
  }

  let itemName = '';
  let itemValue = '';
  let flag = '';
  let postUrl = '';
  let postBody = {};
  if (tag) {
    itemName = plural('tag', tag.split(',').length, false);
    itemValue = tag;
    flag = '--tag';
    postUrl = '/v1/edge-cache/dangerously-delete-by-tags';
    postBody = { tags: tag, revalidationDeadlineSeconds: revalidate };
  } else if (srcimg) {
    itemName = 'source image';
    itemValue = srcimg;
    flag = '--srcimg';
    postUrl = '/v1/edge-cache/dangerously-delete-by-src-images';
    postBody = { srcImages: [srcimg], revalidationDeadlineSeconds: revalidate };
  } else {
    output.error(`The --tag or --srcimg option is required`);
    return 2;
  }

  const msg = `You are about to dangerously delete all cached content associated with ${itemName} ${itemValue} for project ${project.name}`;

  const approval = await requireApproval(
    client,
    dangerouslyDeleteSubcommand.consequence,
    {
      kind: 'change',
      action: `delete cached content for ${itemName} ${itemValue}`,
      noun: 'project',
      target: project.name,
      effects: [
        `Deletes all cached content associated with ${itemName} ${itemValue} for ${project.name}. Cache misses block on revalidation.`,
      ],
      // An agent's approval covers the tags or image it previewed, not
      // another run under the same project name.
      digest: effectsDigest({
        projectId: project.id,
        flag,
        itemValue,
        revalidate: revalidate ?? null,
      }),
    },
    parsedArgs.flags,
    {
      // What people and scripts got before: the same y/N question (not the
      // severe typed name) defaulting to yes, exit 1 without a terminal (no
      // JSON), and exit 0 when they answer no.
      legacy: {
        stopExitCode: 1,
        stopStatus: false,
        declineExitCode: 0,
        question: `${msg}. Continue?`,
        defaultYes: true,
      },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  await client.fetch(`${postUrl}?projectIdOrName=${project.id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(postBody),
  });

  output.print(
    prependEmoji(
      `Successfully deleted all cached content associated with ${itemName} ${itemValue}`,
      emoji('success')
    ) + `\n`
  );
  return 0;
}
