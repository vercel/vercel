import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { printError } from '../../util/error';
import { purgeSubcommand } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import output from '../../output-manager';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import { emoji, prependEmoji } from '../../util/emoji';
import { CachePurgeTelemetryClient } from '../../util/telemetry/commands/cache/purge';
import { effectsDigest, requireApproval } from '../../util/approval';

export default async function purge(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new CachePurgeTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(purgeSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const projectName = parsedArgs.flags['--project'];
  telemetry.trackCliOptionProject(projectName);

  // The project is found before anyone approves the purge, so it reads the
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
  telemetry.trackCliFlagYes(yes);
  telemetry.trackCliOptionConfirmName(parsedArgs.flags['--confirm-name']);
  telemetry.trackCliOptionEffectsDigest(parsedArgs.flags['--effects-digest']);

  const type = parsedArgs.flags['--type'] || 'all';
  telemetry.trackCliOptionType(parsedArgs.flags['--type']);
  const cacheTypeMap = {
    cdn: 'the CDN cache',
    data: 'the Data cache',
    all: 'the CDN cache and Data cache',
  };
  const validTypes = Object.keys(cacheTypeMap);

  if (!validTypes.includes(type)) {
    output.error(
      `Invalid cache type "${type}". Valid types are: ${validTypes.join(', ')}`
    );
    return 1;
  }
  const typeDesciption = cacheTypeMap[type as keyof typeof cacheTypeMap];
  const msg = `You are about to purge ${typeDesciption} for project ${project.name}`;
  const query = new URLSearchParams({ projectIdOrName: project.id }).toString();

  const approval = await requireApproval(
    client,
    purgeSubcommand.consequence,
    {
      kind: 'change',
      action: `purge ${typeDesciption}`,
      noun: 'project',
      target: project.name,
      effects: [
        `Purges ${typeDesciption} for ${project.name}. Requests are served from the origin until the cache fills again.`,
      ],
      // An agent's approval covers the caches it previewed, not another
      // `--type` run under the same project name.
      digest: effectsDigest({ projectId: project.id, type }),
    },
    parsedArgs.flags,
    {
      // What people and scripts got before: the question defaulting to yes,
      // exit 1 without a terminal (no JSON), and exit 0 when they answer no.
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

  const requests = [];

  if (type === 'cdn' || type === 'all') {
    requests.push(
      client.fetch(`/v1/edge-cache/purge-all?${query}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      })
    );
  }

  if (type === 'data' || type === 'all') {
    requests.push(
      client.fetch(`/v1/data-cache/purge-all?${query}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
        },
      })
    );
  }

  await Promise.all(requests);

  output.print(
    prependEmoji(`Successfully purged ${typeDesciption}`, emoji('success')) +
      `\n`
  );
  return 0;
}
