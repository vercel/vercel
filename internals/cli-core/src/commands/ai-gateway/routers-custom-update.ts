import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { runWithJsonOutput } from '../../util/json-output';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  namedAutoRoutersEnabled,
  routerModelId,
} from '../../util/ai-gateway/auto-routers';
import {
  reportRouterReadError,
  reportRouterWriteError,
} from '../../util/ai-gateway/auto-routers-write';
import {
  getVirtualModelConfig,
  isAutoRouter,
  memberSlug,
  parseCustomRouterSlug,
  updateCustomRouter,
  type CustomRouterInput,
  type CustomRouterMember,
} from '../../util/ai-gateway/custom-routers';
import {
  parseMembers,
  printCustomRouterResult,
  selectorInput,
  validateCustomRouterSettings,
} from '../../util/ai-gateway/custom-routers-write';
import {
  aiGatewayStep,
  type Failure,
  parseLeafArguments,
  reportFailure,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewayRoutersCustomUpdateTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers-custom-update';
import { routersCustomUpdateSubcommand } from './command';

export default function update(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => updateRouter(client, argv, true))
    : updateRouter(client, argv, false);
}

async function updateRouter(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayRoutersCustomUpdateTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    routersCustomUpdateSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const { args, flags } = parsed;
  const [arg, ...extra] = args;
  telemetry.trackCliArgumentRouter(arg);
  telemetry.trackCliOptionModel(flags['--model']);
  telemetry.trackCliOptionAddModel(flags['--add-model']);
  telemetry.trackCliOptionRemoveModel(flags['--remove-model']);
  telemetry.trackCliOptionSelector(flags['--selector']);
  telemetry.trackCliOptionDisplayName(flags['--display-name']);
  telemetry.trackCliOptionDescription(flags['--description']);
  telemetry.trackCliFlagJson(flags['--json']);

  const step = (args: string[], when: string) =>
    aiGatewayStep(client, ['routers', 'custom', ...args], when);
  const help = step(['update', '--help'], 'See all options');
  const usage = (message: string, rest: Partial<Failure> = {}) =>
    reportFailure(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message,
      next: [help],
      ...rest,
    });
  const slug = extra.length === 0 ? parseCustomRouterSlug(arg) : undefined;
  if (!slug) {
    return usage(
      'vercel ai-gateway routers custom update takes one custom router: a name or router/<name>.',
      {
        reason:
          arg === undefined
            ? AGENT_REASON.MISSING_ARGUMENTS
            : AGENT_REASON.INVALID_ARGUMENTS,
      }
    );
  }
  const replace = parseMembers(flags['--model'] ?? []);
  if ('failure' in replace) {
    return reportFailure(client, json, { ...replace.failure, next: [help] });
  }
  const add = parseMembers(flags['--add-model'] ?? []);
  if ('failure' in add) {
    return reportFailure(client, json, { ...add.failure, next: [help] });
  }
  const removal = parseMembers(flags['--remove-model'] ?? []);
  if ('failure' in removal) {
    return reportFailure(client, json, { ...removal.failure, next: [help] });
  }
  const remove = removal.models;
  if (replace.models.length > 0 && (add.models.length || remove.length)) {
    return usage(
      "--model replaces every member, so it can't be combined with --add-model or --remove-model."
    );
  }
  const changes: CustomRouterInput = {
    models: replace.models.length > 0 ? replace.models : undefined,
    selector: selectorInput(flags['--selector']),
    displayName: flags['--display-name'],
    description: flags['--description'],
  };
  const edits = add.models.length > 0 || remove.length > 0;
  const modelId = routerModelId(slug);
  if (Object.values(changes).every(value => value === undefined) && !edits) {
    return usage(`Can't update ${modelId}. Pass a setting to change.`);
  }
  const early = validateCustomRouterSettings(`update ${modelId}`, {
    models: changes.models,
    selector: flags['--selector'],
  });
  if (early) {
    return reportFailure(client, json, { ...early, next: [help] });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);
  const failed = (err: unknown) =>
    reportRouterWriteError(client, json, err, {
      group: 'custom',
      verb: 'update',
      slug,
      team,
    });

  if (!client.nonInteractive) {
    output.spinner(`Fetching ${modelId}…`);
  }
  let current;
  try {
    current = await getVirtualModelConfig(client, slug);
  } catch (err) {
    return reportRouterReadError(client, json, err, {
      group: 'custom',
      verb: 'update',
      slug,
      team,
    });
  }
  if (current.kind !== 'router' || isAutoRouter(current)) {
    const auto = current.kind === 'router';
    return reportFailure(client, json, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `${auto ? modelId : slug} is ${auto ? 'an auto router' : 'a virtual model'}, not a custom router.`,
      next:
        auto && namedAutoRoutersEnabled()
          ? [
              aiGatewayStep(
                client,
                ['routers', 'auto', 'update', slug, '--help'],
                'Update it as an auto router'
              ),
            ]
          : [],
    });
  }
  if (edits) {
    const members = current.models ?? [];
    const missing = remove.find(
      target => !members.some(member => removes(target, member))
    );
    if (missing) {
      return usage(
        `Can't update ${modelId}. It has no member ${memberLabel(missing)}.`,
        { next: [step(['inspect', slug], 'See its members')] }
      );
    }
    changes.models = mergeMembers(members, add.models, remove);
    const invalid = validateCustomRouterSettings(`update ${modelId}`, {
      models: changes.models,
    });
    if (invalid) {
      return reportFailure(client, json, {
        ...invalid,
        next: [step(['inspect', slug], 'See its members')],
      });
    }
  }

  if (!client.nonInteractive) {
    output.spinner(`Updating ${modelId}…`);
  }
  try {
    const router = await updateCustomRouter(client, slug, changes);
    return printCustomRouterResult(client, json, 'updated', router);
  } catch (err) {
    return failed(err);
  }
}

function mergeMembers(
  current: CustomRouterMember[],
  add: CustomRouterMember[],
  remove: CustomRouterMember[]
): CustomRouterMember[] {
  const members = current.filter(
    member => !remove.some(target => removes(target, member))
  );
  for (const member of add) {
    const same = members.findIndex(
      m =>
        memberSlug(m) === memberSlug(member) && effortOf(m) === effortOf(member)
    );
    if (same === -1) {
      members.push(member);
    } else {
      members[same] = member;
    }
  }
  return members;
}

function removes(
  target: CustomRouterMember,
  member: CustomRouterMember
): boolean {
  const effort = effortOf(target);
  return (
    memberSlug(target) === memberSlug(member) &&
    (effort === undefined || effortOf(member) === effort)
  );
}

function memberLabel(member: CustomRouterMember): string {
  const effort = effortOf(member);
  return effort ? `${memberSlug(member)}:${effort}` : memberSlug(member);
}

function effortOf(member: CustomRouterMember): string | undefined {
  return typeof member === 'string' ? undefined : member.effort;
}
