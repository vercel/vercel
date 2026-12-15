import chalk from 'chalk';
import plural from 'pluralize';
import { DomainNotFound, DomainPermissionDenied } from '../../util/errors-ts';
import type { Domain } from '@vercel-internals/types';
import type Client from '../../util/client';
import deleteCertById from '../../util/certs/delete-cert-by-id';
import getDomainByName from '../../util/domains/get-domain-by-name';
import { getContextName } from '../../util/get-scope';
import removeAliasById from '../../util/alias/remove-alias-by-id';
import removeDomainByName from '../../util/domains/remove-domain-by-name';
import stamp from '../../util/output/stamp';
import * as ERRORS from '../../util/errors-ts';
import param from '../../util/output/param';
import setCustomSuffix from '../../util/domains/set-custom-suffix';
import { countProjectsForDomain } from '../../util/projects/find-projects-for-domain';
import { getCommandName } from '../../util/pkg-name';
import output from '../../output-manager';
import { DomainsRmTelemetryClient } from '../../util/telemetry/commands/domains/rm';
import { removeSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import {
  jsonNextStep,
  runWithJsonOutput,
  writeJsonFailure,
  writeJsonResult,
  type JsonWarning,
} from '../../util/json-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { requireApproval } from '../../util/approval';
import { canPrompt } from '../../util/can-prompt';
import { withWarnings } from '../../util/renamed-option';

export default async function rm(client: Client, argv: string[]) {
  if (argv.includes('--json')) {
    return runWithJsonOutput(client, () =>
      removeDomainCommand(client, argv, true)
    );
  }
  return removeDomainCommand(client, argv, false);
}

async function removeDomainCommand(
  client: Client,
  argv: string[],
  json: boolean
) {
  const telemetry = new DomainsRmTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(removeSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { args, flags: opts } = parsedArgs;
  const [domainName] = args;

  telemetry.trackCliArgumentDomain(domainName);
  telemetry.trackCliOptionConfirmName(opts['--confirm-name']);
  telemetry.trackCliFlagYes(opts['--yes']);
  telemetry.trackCliFlagJson(opts['--json']);

  if (!domainName) {
    output.error(
      `${getCommandName(`domains remove <domain>`)} expects one argument`
    );
    return 2;
  }

  const contextName = await getContextName(client);

  if (args.length !== 1) {
    output.error(
      `Invalid number of arguments. Usage: ${chalk.cyan(
        `${getCommandName('domains remove <domain>')}`
      )}`
    );
    return 2;
  }

  const domain = await getDomainByName(client, contextName, domainName);
  if (domain instanceof DomainNotFound || domain.name !== domainName) {
    output.error(
      `Domain not found by "${domainName}" under ${chalk.bold(contextName)}`
    );
    output.log(`Run ${getCommandName(`domains ls`)} to see your domains.`);
    if (json) {
      return writeJsonFailure(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.DOMAIN_NOT_FOUND,
          message: `Domain not found by "${domainName}" under ${contextName}.`,
          next: [
            jsonNextStep(client, ['domains', 'list'], 'List your domains'),
          ],
        },
        1
      );
    }
    return 1;
  }

  if (domain instanceof DomainPermissionDenied) {
    output.error(
      `You don't have access to the domain ${domainName} under ${chalk.bold(
        contextName
      )}`
    );
    output.log(`Run ${getCommandName(`domains ls`)} to see your domains.`);
    if (json) {
      return writeJsonFailure(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.PERMISSION_DENIED,
          message: `You don't have access to the domain ${domainName} under ${contextName}.`,
          next: [
            jsonNextStep(client, ['domains', 'list'], 'List your domains'),
          ],
        },
        1
      );
    }
    return 1;
  }

  const projectCount = await countProjectsForDomain(client, domain.name);
  const warnings: JsonWarning[] = [];
  // An approval passed as an option skips the preview and its later prompt.
  const approvedByOption =
    opts['--confirm-name'] !== undefined || Boolean(opts['--yes']);
  const inUse =
    typeof projectCount === 'number' && projectCount > 0
      ? `The domain is currently used by ${plural('project', projectCount, true)}.`
      : undefined;

  if (inUse) {
    // The approval preview lists this. Without a preview, print it here.
    if (approvedByOption) {
      output.warn(inUse);
    }
    warnings.push({ reason: 'domain_in_use', message: inUse });
  }

  const approval = await requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'remove',
      noun: 'domain',
      target: domain.name,
      team: contextName,
      effects: [
        `Removes the domain ${domain.name} from ${contextName}, with any aliases, certificates, and custom suffix it has.`,
        ...(inUse ? [inUse] : []),
      ],
    },
    opts,
    {
      // What people and scripts got before: `action_required` with exit 1
      // with `--json`, exit 0 when they answer no, and a piped answer.
      legacy: {
        stopExitCode: 1,
        stopStatus: 'action_required',
        declineExitCode: 0,
        pipedAnswer: true,
      },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  const exitCode = await removeDomain(
    client,
    contextName,
    // A person who answered the prompt is asked again about conflicts, as
    // before. An approval by option, or a piped answer, covers them.
    approvedByOption || !canPrompt(client),
    domain,
    warnings
  );
  if (json && exitCode === 0) {
    return writeJsonResult(
      client,
      withWarnings(
        {
          domain: { id: domain.id, name: domain.name },
          outcome: 'removed',
          ...(warnings.length > 0 ? { warnings } : {}),
          next: [
            jsonNextStep(
              client,
              ['domains', 'list'],
              'List the remaining domains'
            ),
          ],
        },
        approval.warnings
      )
    );
  }
  return exitCode;
}

async function removeDomain(
  client: Client,
  contextName: string,
  skipConfirmation: boolean,
  domain: Domain,
  warnings: JsonWarning[],
  aliasIds: string[] = [],
  certIds: string[] = [],
  suffix: boolean = false,
  attempt: number = 1
): Promise<number> {
  const removeStamp = stamp();
  output.debug(`Removing domain`);

  for (const id of aliasIds) {
    output.debug(`Removing alias ${id}`);
    try {
      await removeAliasById(client, id);
    } catch (err: unknown) {
      // Ignore if the alias does not exist anymore
      if (!ERRORS.isAPIError(err) || err.status !== 404) {
        throw err;
      }
    }
  }

  for (const id of certIds) {
    output.debug(`Removing cert ${id}`);
    try {
      await deleteCertById(client, id);
    } catch (err: unknown) {
      // Ignore if the cert does not exist anymore
      if (!ERRORS.isAPIError(err) || err.status !== 404) {
        throw err;
      }
    }
  }

  if (suffix) {
    output.debug(`Removing custom suffix`);
    await setCustomSuffix(client, contextName, domain.name, null);
  }

  const removeResult = await removeDomainByName(
    client,
    contextName,
    domain.name
  );

  if (removeResult instanceof ERRORS.DomainNotFound) {
    output.error(`Domain not found under ${chalk.bold(contextName)}`);
    output.log(`Run ${getCommandName(`domains ls`)} to see your domains.`);
    return 1;
  }

  if (removeResult instanceof ERRORS.DomainPermissionDenied) {
    output.error(
      `You don't have permissions over domain ${chalk.underline(
        removeResult.meta.domain
      )} under ${chalk.bold(removeResult.meta.context)}.`
    );
    return 1;
  }

  if (removeResult instanceof ERRORS.DomainRemovalConflict) {
    if (attempt >= 2) {
      output.error(removeResult.message);
      return 1;
    }

    const {
      aliases,
      certs,
      suffix,
      transferring,
      pendingAsyncPurchase,
      resolvable,
    } = removeResult.meta;
    if (transferring) {
      output.error(
        `${param(
          domain.name
        )} transfer should be declined or approved before removing.`
      );
      return 1;
    }

    if (pendingAsyncPurchase) {
      output.error(
        `Cannot remove ${param(
          domain.name
        )} because it is still in the process of being purchased.`
      );
      return 1;
    }

    if (!resolvable) {
      output.error(removeResult.message);
      return 1;
    }

    output.log(
      `We found conflicts when attempting to remove ${param(domain.name)}.`
    );

    if (aliases.length > 0) {
      output.warn(
        `This domain's ${chalk.bold(
          plural('alias', aliases.length, true)
        )} will be removed. Run ${getCommandName(`alias ls`)} to list them.`
      );
      warnings.push({
        reason: 'aliases_removed',
        message: `Removed the domain's ${plural('alias', aliases.length, true)}.`,
      });
    }

    if (certs.length > 0) {
      output.warn(
        `This domain's ${chalk.bold(
          plural('certificate', certs.length, true)
        )} will be removed. Run ${getCommandName(`cert ls`)} to list them.`
      );
      warnings.push({
        reason: 'certs_removed',
        message: `Removed the domain's ${plural('certificate', certs.length, true)}.`,
      });
    }

    if (suffix) {
      output.warn(
        `The ${chalk.bold(`custom suffix`)} associated with this domain.`
      );
      warnings.push({
        reason: 'custom_suffix_removed',
        message: "Removed the domain's custom suffix.",
      });
    }

    if (
      !skipConfirmation &&
      !(await client.input.confirm(
        `Remove conflicts associated with domain?`,
        false
      ))
    ) {
      output.log('Canceled');
      return 0;
    }

    return removeDomain(
      client,
      contextName,
      skipConfirmation,
      domain,
      warnings,
      aliases,
      certs,
      suffix,
      attempt + 1
    );
  }

  output.success(`Domain ${chalk.bold(domain.name)} removed ${removeStamp()}`);
  return 0;
}
