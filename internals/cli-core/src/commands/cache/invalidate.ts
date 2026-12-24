import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { printError } from '../../util/error';
import { invalidateSubcommand } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import output from '../../output-manager';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import { formatProject } from '../../util/projects/format-project';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { emoji, prependEmoji } from '../../util/emoji';
import { CacheInvalidateTelemetryClient } from '../../util/telemetry/commands/cache/invalidate';
import plural from 'pluralize';

export default async function invalidate(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new CacheInvalidateTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    invalidateSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  if (parsedArgs.flags['--yes']) {
    const typed =
      client.argv.includes('-y') && !client.argv.includes('--yes')
        ? '-y'
        : '--yes';
    output.warning(
      `${typed} is deprecated for this command and has no effect. Remove it.`
    );
  }

  const projectName = parsedArgs.flags['--project'];
  telemetry.trackCliOptionProject(projectName);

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
  const tag = parsedArgs.flags['--tag'];
  const srcimg = parsedArgs.flags['--srcimg'];
  // `--yes` is deprecated. It changes nothing: marking content stale never
  // asks, since the content is still served while it revalidates.
  telemetry.trackCliFlagYes(parsedArgs.flags['--yes']);
  telemetry.trackCliOptionTag(tag);
  telemetry.trackCliOptionSrcimg(srcimg);

  if (tag && srcimg) {
    output.error(`Cannot use both --tag and --srcimg options`);
    return 2;
  }

  let itemName = '';
  let itemValue = '';
  let postUrl = '';
  let postBody = {};
  if (tag) {
    itemName = plural('tag', tag.split(',').length, false);
    itemValue = tag;
    postUrl = '/v1/edge-cache/invalidate-by-tags';
    postBody = { tags: tag };
  } else if (srcimg) {
    itemName = 'source image';
    itemValue = srcimg;
    postUrl = '/v1/edge-cache/invalidate-by-src-images';
    postBody = { srcImages: [srcimg] };
  } else {
    output.error(`The --tag or --srcimg option is required`);
    return 2;
  }

  // The project came from the directory's link, so say which one this acts
  // on. A project named with `--project` is already in the command.
  if (!projectName) {
    printAlignedLabel('Project', formatProject(org.slug, project.name));
  }

  await client.fetch(`${postUrl}?projectIdOrName=${project.id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(postBody),
  });

  output.print(
    prependEmoji(
      `Successfully invalidated all cached content associated with ${itemName} ${itemValue}`,
      emoji('success')
    ) + `\n`
  );
  return 0;
}
