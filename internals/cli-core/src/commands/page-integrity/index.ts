import type Client from '../../util/client';
import { parseArguments, isArgumentError } from '../../util/get-args';
import { jsonOption } from '../../util/arg-common';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import {
  collectionCommands as commands,
  collectionSubcommand,
  connectionsCommand,
  disableCommand,
  enableCommand,
  headersCommand,
  scriptsCommand,
  statusCommand,
} from './command';
import disable from './disable';
import enable from './enable';
import inspect from './inspect';
import list from './list';
import { approve, reject } from './review';
import status from './status';
import { pageIntegrityError, telemetryFor, type TypedNames } from './shared';

const collections = {
  scripts: getCommandAliases(scriptsCommand),
  headers: getCommandAliases(headersCommand),
  connections: getCommandAliases(connectionsCommand),
};

export default async function pageIntegrity(client: Client): Promise<number> {
  const argv = client.argv.slice(2);
  const json = Boolean(
    parseArguments(argv, getFlagsSpecification([jsonOption]), {
      permissive: true,
    }).flags['--json']
  );
  try {
    const routing = parseArguments(
      argv,
      getFlagsSpecification([
        ...collectionSubcommand('scripts', 'list').options,
        // `approve` and `reject` take values that would otherwise read as a
        // command name. Both take the same ones.
        ...collectionSubcommand('scripts', 'approve').options,
        ...collectionSubcommand('headers', 'approve').options,
        ...statusCommand.options,
        ...enableCommand.options,
        ...disableCommand.options,
      ]),
      { permissive: true }
    );
    const resource = getSubcommand(routing.args.slice(1), {
      ...collections,
      status: getCommandAliases(statusCommand),
      enable: getCommandAliases(enableCommand),
      disable: getCommandAliases(disableCommand),
    });
    // `vercel page-integrity` on its own runs status.
    if (routing.args.length === 1 || resource.subcommand === 'status') {
      return await runWithoutPromptsIfJson(client, json, () =>
        status(client, json, resource.subcommandOriginal, resource.args)
      );
    }
    if (resource.subcommand === 'enable') {
      return await runWithoutPromptsIfJson(client, json, () =>
        enable(client, json, resource.subcommandOriginal, resource.args)
      );
    }
    if (resource.subcommand === 'disable') {
      return await runWithoutPromptsIfJson(client, json, () =>
        disable(client, json, resource.subcommandOriginal, resource.args)
      );
    }
    if (
      typeof resource.subcommand !== 'string' ||
      !(resource.subcommand in commands)
    ) {
      return pageIntegrityError(
        client,
        json,
        {
          reason: 'invalid_arguments',
          message: 'Unknown Page Integrity command.',
          next: [{ command: 'vercel page-integrity --help' }],
        },
        2
      );
    }
    const collection = resource.subcommand as keyof typeof commands;
    const aliases = (name: 'list' | 'inspect' | 'approve' | 'reject') =>
      getCommandAliases(collectionSubcommand(collection, name));
    const action = getSubcommand(resource.args, {
      list: aliases('list'),
      inspect: aliases('inspect'),
      approve: aliases('approve'),
      reject: aliases('reject'),
    });
    if (
      action.subcommand !== 'list' &&
      action.subcommand !== 'inspect' &&
      action.subcommand !== 'approve' &&
      action.subcommand !== 'reject'
    ) {
      return pageIntegrityError(
        client,
        json,
        {
          reason: 'invalid_arguments',
          message: 'Unknown Page Integrity action.',
          next: [{ command: `vercel page-integrity ${collection} --help` }],
        },
        2
      );
    }
    const typed = {
      resource: resource.subcommandOriginal,
      action: action.subcommandOriginal,
    };
    const run = { list: runList, inspect, approve, reject }[action.subcommand];
    return await runWithoutPromptsIfJson(client, json, () =>
      run(client, json, collection, typed)
    );
  } catch (error) {
    if (!isArgumentError(error)) throw error;
    return pageIntegrityError(
      client,
      json,
      {
        reason: 'invalid_arguments',
        message: error.message,
        next: [{ command: helpFor(argv) }],
      },
      2
    );
  }
}

const commandNames = new Map(
  [
    statusCommand,
    enableCommand,
    disableCommand,
    scriptsCommand,
    headersCommand,
    connectionsCommand,
  ].flatMap(command =>
    getCommandAliases(command).map(alias => [alias, command.name] as const)
  )
);

// A collection's actions by every name they answer to. The three collections
// have the same ones.
const actionNames = new Map(
  scriptsCommand.subcommands.flatMap(subcommand =>
    getCommandAliases(subcommand).map(
      alias => [alias, subcommand.name] as const
    )
  )
);

// A flag error stops routing before the command is known, so pick it from the
// first argument that isn't a flag, and a collection's action from the one
// after it.
function helpFor(argv: string[]): string {
  const words = argv.slice(1).filter(arg => !arg.startsWith('-'));
  const name = commandNames.get(words[0] ?? '');
  if (!name) return 'vercel page-integrity --help';
  const action = name in commands ? actionNames.get(words[1] ?? '') : undefined;
  return `vercel page-integrity ${action ? `${name} ${action}` : name} --help`;
}

type Collection = keyof typeof commands;

// --json output is usually read by a script or agent, which a prompt would
// leave hanging.
async function runWithoutPromptsIfJson(
  client: Client,
  json: boolean,
  run: () => Promise<number>
): Promise<number> {
  const nonInteractive = client.nonInteractive;
  if (json) client.nonInteractive = true;
  try {
    return await run();
  } finally {
    client.nonInteractive = nonInteractive;
  }
}

async function runList(
  client: Client,
  json: boolean,
  collection: Collection,
  typed: TypedNames
): Promise<number> {
  const { args, flags } = parseArguments(
    client.argv.slice(2),
    getFlagsSpecification(collectionSubcommand(collection, 'list').options)
  );
  // The first three args are `page-integrity <collection> list`.
  if (args.length > 3) {
    return pageIntegrityError(
      client,
      json,
      {
        reason: 'invalid_arguments',
        message: 'Page Integrity list does not accept positional arguments.',
      },
      2
    );
  }
  const telemetry = telemetryFor(client, collection, typed);
  telemetry.trackCliSubcommandList(typed.action);
  telemetry.trackCliFlagJson(flags['--json']);
  telemetry.trackCliFlagAll(flags['--all']);
  telemetry.trackCliOptionProject(flags['--project']);
  telemetry.trackCliOptionLimit(flags['--limit']);
  telemetry.trackCliOptionNext(flags['--next']);
  telemetry.trackCliOptionStatus(flags['--status']);
  return list(client, collection, flags);
}
