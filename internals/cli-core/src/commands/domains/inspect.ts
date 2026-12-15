import chalk from 'chalk';
import { DomainNotFound, DomainPermissionDenied } from '../../util/errors-ts';
import type Client from '../../util/client';
import type { Cert } from '@vercel-internals/types';
import stamp from '../../util/output/stamp';
import formatDate from '../../util/format-date';
import formatNSTable from '../../util/format-ns-table';
import getDomainByName from '../../util/domains/get-domain-by-name';
import { getContextName } from '../../util/get-scope';
import formatTable from '../../util/format-table';
import { findProjectsForDomain } from '../../util/projects/find-projects-for-domain';
import getDomainPrice from '../../util/domains/get-domain-price';
import { getCommandName } from '../../util/pkg-name';
import {
  getDomainConfigV6,
  type DomainConfigConflict,
} from '../../util/domains/get-domain-config-v6';
import {
  CERT_ISSUANCE_WINDOW_MS,
  findCertCoveringName,
  getActiveCertsForDomain,
  getCertCoveringName,
} from '../../util/certs/get-active-certs-for-domain';
import { isAPIError } from '../../util/errors-ts';
import { getDomainRegistrar } from '../../util/domains/get-domain-registrar';
import { DomainsInspectTelemetryClient } from '../../util/telemetry/commands/domains/inspect';
import output from '../../output-manager';
import { inspectSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { validateJsonOutput } from '../../util/output-format';
import { remoteText } from '../../util/output/remote-text';
import {
  getRegistrantVerification,
  type RegistrantVerification,
} from '../../util/domains/get-registrant-verification';
import {
  jsonNextStep,
  writeJsonFailure,
  type JsonNextStep,
  type JsonWarning,
} from '../../util/json-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';

/** Caps the hostnames named in one warning. */
const MAX_LISTED_NAMES = 5;

interface CertificateCoverage {
  name: string;
  /** `null` when the certificates could not be listed and coverage is unknown. */
  covered: boolean | null;
  id: string | null;
  expiresAt: string | null;
}

/** The inspected domain when it is assigned and no certificate covers it. */
interface MissingCertificate {
  name: string;
  /** `false` when the domain's DNS configuration could not be read. */
  dnsChecked: boolean;
  /** Milliseconds since the hostname was assigned or verified, when the API reports it. */
  assignedForMs: number | null;
}

function isCertificatePending({
  dnsChecked,
  assignedForMs,
}: MissingCertificate): boolean {
  return (
    dnsChecked &&
    assignedForMs !== null &&
    assignedForMs < CERT_ISSUANCE_WINDOW_MS
  );
}

/** One line for the registrant verification row. */
function formatRegistrantVerification(
  verification: RegistrantVerification
): string {
  switch (verification.status) {
    case 'verified':
      return 'Verified';
    case 'unknown':
      return "Couldn't check. Run with --debug to see why";
    case 'pending': {
      const minutes = Math.ceil(verification.retryAfter / 60);
      return `Pending: the registrar reports it 30 minutes after purchase. Check again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
    }
    case 'unverified': {
      const to = verification.email ? ` sent to ${verification.email}` : '';
      const by = verification.verifyBy
        ? ` by ${formatDate(verification.verifyBy)}`
        : '';
      return `Not verified: confirm the email${to}${by}, or the registry may suspend the domain`;
    }
  }
}

export default async function inspect(client: Client, argv: string[]) {
  const telemetry = new DomainsInspectTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(inspectSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error, client);
    return 2;
  }
  const { args, flags } = parsedArgs;
  const [domainName] = args;

  telemetry.trackCliOptionFormat(flags['--format']);
  telemetry.trackCliFlagJson(flags['--json']);
  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  const inspectStamp = stamp();

  if (!domainName) {
    output.error(
      `${getCommandName(`domains inspect <domain>`)} expects one argument`
    );
    return 2;
  }

  telemetry.trackCliArgumentDomain(domainName);

  if (args.length !== 1) {
    output.error(
      `Invalid number of arguments. Usage: ${chalk.cyan(
        `${getCommandName('domains inspect <domain>')}`
      )}`
    );
    return 2;
  }

  output.debug(`Fetching domain info`);

  const contextName = await getContextName(client);
  // With --json, stderr carries only an error document, never progress.
  if (!asJson) {
    output.spinner(
      `Fetching Domain ${domainName} under ${chalk.bold(contextName)}`
    );
  }

  const information = await fetchInformation({
    client,
    contextName,
    domainName,
    asJson,
  });

  if (typeof information === 'number') {
    return information;
  }

  const {
    domain,
    projects,
    renewalPrice,
    domainConfig,
    certificates,
    inspectedMissingCertificate,
    otherUncoveredNames,
    certificateCheckFailed,
    registrantVerification,
  } = information;
  const misconfigured = domainConfig?.misconfigured ?? null;
  const conflicts = domainConfig ? (domainConfig.conflicts ?? []) : null;
  const warnings: InspectWarning[] = [];
  if (misconfigured || (conflicts && conflicts.length > 0)) {
    warnings.push(
      dnsWarning(client, domainName, misconfigured === true, conflicts ?? [])
    );
  }
  if (inspectedMissingCertificate) {
    warnings.push(
      missingCertificateWarning(client, inspectedMissingCertificate)
    );
  }
  if (otherUncoveredNames.length > 0) {
    warnings.push(uncoveredNamesWarning(client, otherUncoveredNames));
  }
  if (certificateCheckFailed) {
    warnings.push({
      reason: AGENT_REASON.CERTIFICATE_CHECK_FAILED,
      headline: `Couldn't check SSL certificate coverage for ${domainName}.`,
      recovery: {
        instruction: 'Check again with --debug to see why',
        next: jsonNextStep(
          client,
          [
            'domains',
            'inspect',
            domainName,
            // The run's own global flags are appended, so it may already be there.
            ...(client.argv.includes('--debug') ? [] : ['--debug']),
          ],
          'See why the certificate check failed'
        ),
      },
    });
  }
  const next = warnings.flatMap(({ recovery }) =>
    recovery ? [recovery.next] : []
  );

  if (asJson) {
    output.stopSpinner();
    client.stdout.write(
      `${JSON.stringify(
        {
          domain: {
            name: domain.name,
            registrar: getDomainRegistrar(domain),
            expiresAt: domain.expiresAt,
            creator: domain.creator.username,
            createdAt: domain.createdAt,
            edgeNetwork: true,
            renewalPrice: domain.boughtAt && renewalPrice ? renewalPrice : null,
          },
          nameservers: {
            intended: domain.intendedNameservers,
            current: domain.nameservers,
          },
          projects: projects.map(({ project, domains, redirects }) => ({
            name: project.name,
            domains,
            redirects,
          })),
          configuration: { misconfigured, conflicts },
          certificates,
          warnings: warnings.map(
            ({ reason, headline }): JsonWarning => ({
              reason,
              message: headline,
            })
          ),
          ...(next.length > 0 ? { next } : {}),
          registrantVerification,
        },
        null,
        2
      )}\n`
    );
    return 0;
  }

  output.log(
    `Domain ${domainName} found under ${chalk.bold(contextName)} ${chalk.gray(
      inspectStamp()
    )}`
  );
  output.print('\n');
  output.print(chalk.bold('  General\n\n'));
  output.print(`    ${chalk.cyan('Name')}\t\t\t${domain.name}\n`);
  output.print(
    `    ${chalk.cyan('Registrar')}\t\t\t${getDomainRegistrar(domain)}\n`
  );
  output.print(
    `    ${chalk.cyan('Expiration Date')}\t\t${formatDate(domain.expiresAt)}\n`
  );
  output.print(
    `    ${chalk.cyan('Creator')}\t\t\t${domain.creator.username}\n`
  );
  output.print(
    `    ${chalk.cyan('Created At')}\t\t\t${formatDate(domain.createdAt)}\n`
  );
  output.print(`    ${chalk.cyan('Edge Network')}\t\tyes\n`);
  output.print(
    `    ${chalk.cyan('Renewal Price')}\t\t${
      domain.boughtAt && renewalPrice ? `$${renewalPrice} USD` : chalk.gray('-')
    }\n`
  );
  if (registrantVerification) {
    output.print(
      `    ${chalk.cyan('Registrant Email')}\t\t${formatRegistrantVerification(
        registrantVerification
      )}\n`
    );
  }

  output.print('\n');

  output.print(chalk.bold('  Nameservers\n\n'));
  output.print(
    `${formatNSTable(domain.intendedNameservers, domain.nameservers, {
      extraSpace: '    ',
    })}\n`
  );
  output.print('\n');

  if (Array.isArray(projects) && projects.length > 0) {
    output.print(chalk.bold('  Projects\n'));

    const table = formatTable(
      ['Project', 'Domains'],
      ['l', 'l'],
      [
        {
          rows: projects.map(({ project, domains, redirects }) => {
            const cols = domains.length
              ? domains
                  .map(name => {
                    const r = redirects.find(r => r.domain === name);
                    if (!r) return name;
                    const code = r.redirectStatusCode
                      ? ` (${r.redirectStatusCode})`
                      : '';
                    return `${name} -> ${r.redirect}${code}`;
                  })
                  .join(', ')
              : '-';

            return [project.name, cols];
          }),
        },
      ]
    );

    output.print(
      table
        .split('\n')
        .map(line => `   ${line}`)
        .join('\n')
    );

    output.print('\n');
  }

  for (const warning of warnings) {
    output.warning(formatWarning(warning));
    output.print('\n');
  }

  return null;
}

/**
 * A warning with its parts kept apart. Human output prints them together.
 * JSON puts the headline in `warnings` and the command in `next`.
 */
interface InspectWarning {
  reason: string;
  headline: string;
  /** Rows under the headline in human output. JSON has the same data in its own fields. */
  details?: string[];
  recovery?: { instruction: string; next: JsonNextStep };
}

function formatWarning({
  headline,
  details = [],
  recovery,
}: InspectWarning): string {
  return [
    headline,
    ...details,
    ...(recovery
      ? ['', `${recovery.instruction}:`, `  ${recovery.next.command}`]
      : []),
  ].join('\n');
}

function dnsWarning(
  client: Client,
  domainName: string,
  misconfigured: boolean,
  conflicts: DomainConfigConflict[]
): InspectWarning {
  const reason = AGENT_REASON.DNS_CHANGE_REQUIRED;
  if (conflicts.length === 0) {
    return {
      reason,
      headline: `${domainName} is not configured properly.`,
      recovery: {
        instruction: 'See the DNS records it needs',
        next: jsonNextStep(
          client,
          ['domains', 'verify', domainName],
          'See the DNS records it needs'
        ),
      },
    };
  }
  const records = conflicts.map(({ name, type, value }) => ({
    name: remoteText(name),
    type,
    value: remoteText(value),
  }));
  const typeWidth = Math.max(...records.map(({ type }) => type.length));
  const nameWidth = Math.max(...records.map(({ name }) => name.length));
  // Removing the conflicting records does not add the ones a misconfigured
  // domain is missing, so that case sends the user back to verify for the rest.
  return {
    reason,
    headline: misconfigured
      ? `${domainName} is not configured properly and has DNS records that conflict with Vercel.`
      : `${domainName} has DNS records that conflict with Vercel.`,
    details: records.map(
      ({ name, type, value }) =>
        `${type.padEnd(typeWidth)}  ${name.padEnd(nameWidth)}  ${value}`
    ),
    recovery: {
      instruction: misconfigured
        ? 'Remove them at your DNS provider, then see the records it still needs'
        : 'Remove them at your DNS provider, then verify the configuration',
      next: jsonNextStep(
        client,
        ['domains', 'verify', domainName],
        'Re-check after removing the conflicting DNS records'
      ),
    },
  };
}

function uncoveredNamesWarning(
  client: Client,
  names: string[]
): InspectWarning {
  const [first] = names;
  const next = jsonNextStep(
    client,
    ['domains', 'verify', first],
    `Check why ${remoteText(first)} has no certificate`
  );
  if (names.length === 1) {
    return {
      reason: AGENT_REASON.CERTIFICATE_MISSING,
      headline: `No active SSL certificate covers ${remoteText(first)} on Vercel.`,
      recovery: { instruction: 'Check its DNS configuration', next },
    };
  }
  const listed = names.slice(0, MAX_LISTED_NAMES);
  return {
    reason: AGENT_REASON.CERTIFICATE_MISSING,
    headline: `${names.length} assigned domains have no active SSL certificate on Vercel.`,
    details: [
      ...listed.map(name => remoteText(name)),
      ...(names.length > listed.length
        ? [`and ${names.length - listed.length} more`]
        : []),
    ],
    recovery: { instruction: 'Check the DNS configuration of one', next },
  };
}

function missingCertificateWarning(
  client: Client,
  missingCertificate: MissingCertificate
): InspectWarning {
  const { dnsChecked, assignedForMs } = missingCertificate;
  const name = remoteText(missingCertificate.name);
  if (isCertificatePending(missingCertificate) && assignedForMs !== null) {
    const minutes = Math.floor(assignedForMs / 60_000);
    const added =
      minutes < 1
        ? 'less than a minute ago'
        : `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
    return {
      reason: AGENT_REASON.CERTIFICATE_PENDING,
      headline: `No SSL certificate covers ${name} yet. It was added ${added} and Vercel is still issuing one.`,
    };
  }
  const headline = `No active SSL certificate covers ${name} on Vercel.`;
  if (!dnsChecked) {
    return {
      reason: AGENT_REASON.CERTIFICATE_MISSING,
      headline: `${headline} Its DNS configuration couldn't be checked.`,
      recovery: {
        instruction: 'Check its DNS configuration',
        next: jsonNextStep(
          client,
          ['domains', 'verify', missingCertificate.name],
          `Check the DNS configuration of ${name}`
        ),
      },
    };
  }
  return {
    reason: AGENT_REASON.CERTIFICATE_MISSING,
    headline,
    recovery: {
      instruction: 'Issue an SSL certificate',
      next: jsonNextStep(
        client,
        ['certs', 'issue', missingCertificate.name],
        `Issue an SSL certificate for ${name}`
      ),
    },
  };
}

async function fetchInformation({
  client,
  contextName,
  domainName,
  asJson,
}: {
  client: Client;
  contextName: string;
  domainName: string;
  asJson: boolean;
}) {
  const [domain, renewalPrice] = await Promise.all([
    getDomainByName(client, contextName, domainName, { ignoreWait: true }),
    getDomainPrice(client, domainName)
      .then(res => (res instanceof Error ? null : res.renewalPrice))
      .catch(() => null),
  ]);

  if (domain instanceof DomainNotFound) {
    // With --json, stderr carries only the error document, so the human
    // error and hints are left out.
    if (asJson) {
      output.stopSpinner();
      return writeJsonFailure(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.DOMAIN_NOT_FOUND,
          message: `Domain not found by "${domainName}" under ${contextName}.`,
          next: [
            jsonNextStep(
              client,
              ['domains', 'check', domainName],
              'Find out if the domain can be bought'
            ),
            jsonNextStep(
              client,
              ['domains', 'price', domainName],
              'Get the price of the domain'
            ),
            jsonNextStep(client, ['domains', 'list'], 'List your domains'),
          ],
        },
        1
      );
    }
    output.prettyError(domain);
    // People often inspect a domain they don't own yet, to see if they can
    // buy it. Point to the commands that answer that.
    output.log(
      `To find out if you can buy it, run ${getCommandName(`domains check ${domainName}`)}.`
    );
    output.log(
      `To get its price, run ${getCommandName(`domains price ${domainName}`)}.`
    );
    output.log(`To see your domains, run ${getCommandName('domains ls')}.`);
    return 1;
  }

  if (domain instanceof DomainPermissionDenied) {
    output.prettyError(domain);
    output.log(`Run ${getCommandName(`domains ls`)} to see your domains.`);
    return 1;
  }

  const [projects, config, registrantVerification] = await Promise.all([
    findProjectsForDomain(client, domainName),
    getDomainConfigV6(client, domainName),
    // Only a domain registered with Vercel has a registrant to verify.
    domain.boughtAt
      ? getRegistrantVerification(client, domainName, domain.boughtAt)
      : null,
  ]);

  if (projects instanceof Error) {
    output.prettyError(projects);
    return 1;
  }

  const assignedNames = Array.from(
    new Set(projects.flatMap(({ domains }) => domains))
  );
  const changedAtByName: Record<string, number> = Object.assign(
    {},
    ...projects.map(({ domainChangedAt }) => domainChangedAt)
  );
  const now = Date.now();
  const assignedForMs = (name: string): number | null => {
    const changedAt = changedAtByName[name];
    return changedAt === undefined ? null : now - changedAt;
  };
  const activeCerts =
    assignedNames.length > 0
      ? await getActiveCertsForDomain(client, domain.name)
      : { certs: [], complete: true };
  if (activeCerts instanceof Error) {
    output.debug(`Certificate listing failed: ${activeCerts.message}`);
  }
  let inspectedLookupFailed = false;
  const certificates = await Promise.all(
    assignedNames.map(async (name): Promise<CertificateCoverage> => {
      const unknown = { name, covered: null, id: null, expiresAt: null };
      if (activeCerts instanceof Error) {
        return unknown;
      }
      let cert: Cert | null | undefined = findCertCoveringName(
        activeCerts.certs,
        name
      );
      if (!cert && !activeCerts.complete) {
        // A partial listing can't show that no certificate covers a name.
        // Only the inspected domain gets a lookup of its own.
        if (name !== domain.name) {
          return unknown;
        }
        const found = await getCertCoveringName(client, name);
        if (found instanceof Error) {
          output.debug(`Certificate lookup failed: ${found.message}`);
          inspectedLookupFailed = true;
          return unknown;
        }
        cert = found;
      }
      return cert
        ? { name, covered: true, id: cert.uid, expiresAt: cert.expiration }
        : { name, covered: false, id: null, expiresAt: null };
    })
  );

  const domainConfig = isAPIError(config) ? null : config;
  const uncoveredNames = certificates
    .filter(({ covered }) => covered === false)
    .map(({ name }) => name);
  // A misconfigured domain needs its DNS fixed before a certificate can be
  // issued, and the DNS warning already covers it.
  const inspectedMissingCertificate: MissingCertificate | null =
    uncoveredNames.includes(domain.name) && domainConfig?.misconfigured !== true
      ? {
          name: domain.name,
          dnsChecked: domainConfig !== null,
          assignedForMs: assignedForMs(domain.name),
        }
      : null;
  // Only the inspected domain's DNS is known here, so the other hostnames are
  // summarized and left to `domains verify`. Recently assigned ones are left
  // out because their certificate is probably still being issued.
  const otherUncoveredNames = uncoveredNames.filter(name => {
    const age = assignedForMs(name);
    return (
      name !== domain.name && (age === null || age >= CERT_ISSUANCE_WINDOW_MS)
    );
  });

  return {
    domain,
    projects,
    renewalPrice,
    domainConfig,
    certificates,
    inspectedMissingCertificate,
    otherUncoveredNames,
    certificateCheckFailed:
      activeCerts instanceof Error || inspectedLookupFailed,
    registrantVerification,
  };
}
