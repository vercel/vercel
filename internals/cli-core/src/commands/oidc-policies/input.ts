import type Client from '../../util/client';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { ProjectNotFound } from '../../util/errors-ts';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import {
  findAppBySlug,
  OIDC_POLICY_APP_SLUGS,
  type OidcPolicyApp,
  type OidcPolicyClaim,
  VCR_ACCESS_LEVELS,
  VCR_ACCESS_PERMISSIONS,
  type VcrAccess,
} from '../../util/oidc-policies/api';
import { fail, step, usageError } from './shared';

/** Splits a comma-separated option value, dropping empty entries. */
export function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

/** Returns the value, or an exit code after reporting the problem. */
type Result<T> = T | { exitCode: number };

export function isExit<T>(result: Result<T>): result is { exitCode: number } {
  return (
    typeof result === 'object' &&
    result !== null &&
    'exitCode' in result &&
    Object.keys(result).length === 1
  );
}

export function readApp(
  client: Client,
  json: boolean,
  slug: string | undefined,
  subcommand: string
): Result<OidcPolicyApp | undefined> {
  if (slug === undefined) return undefined;
  const app = findAppBySlug(slug);
  if (!app) {
    return {
      exitCode: usageError(
        client,
        json,
        `--app must be one of ${OIDC_POLICY_APP_SLUGS.join(', ')}.`,
        subcommand
      ),
    };
  }
  return app;
}

/**
 * Parses repeated `--claim NAME=VALUE` options. Repeating a name adds a value
 * to that claim. Values match exactly. Which other claims an issuer needs is
 * the API's rule, so only `aud`, which every policy needs, is checked here.
 */
export function readClaims(
  client: Client,
  json: boolean,
  raw: string[],
  subcommand: string
): Result<OidcPolicyClaim[]> {
  const claims = new Map<string, string[]>();
  for (const entry of raw) {
    const separator = entry.indexOf('=');
    const name = separator === -1 ? '' : entry.slice(0, separator).trim();
    const value = separator === -1 ? '' : entry.slice(separator + 1).trim();
    if (!name || !value) {
      return {
        exitCode: usageError(
          client,
          json,
          `--claim takes NAME=VALUE, such as repository=acme/web. Got "${entry}".`,
          subcommand
        ),
      };
    }
    const values = claims.get(name) ?? [];
    if (!values.includes(value)) values.push(value);
    claims.set(name, values);
  }
  if (!claims.has('aud')) {
    return {
      exitCode: usageError(
        client,
        json,
        'An OIDC policy must match the aud claim. Add --claim aud=<AUDIENCE>.',
        subcommand
      ),
    };
  }
  return [...claims].map(([name, values]) => ({
    name,
    values: values.map(value => ({ value, wildcards: false })),
  }));
}

/**
 * `--claim` values match exactly, but policies created through the API or
 * Terraform can have wildcard values. A value that is a wildcard on the
 * current policy stays one when it is passed again, so `update --claim`
 * doesn't quietly turn it into an exact match.
 */
export function keepWildcards(
  claims: OidcPolicyClaim[],
  current: OidcPolicyClaim[]
): OidcPolicyClaim[] {
  return claims.map(claim => {
    const currentValues = current.find(c => c.name === claim.name)?.values;
    return {
      name: claim.name,
      values: claim.values.map(({ value }) => ({
        value,
        wildcards:
          currentValues?.some(v => v.value === value && v.wildcards) ?? false,
      })),
    };
  });
}

export function readIssuer(
  client: Client,
  json: boolean,
  issuer: string | undefined,
  subcommand: string
): Result<string> {
  if (!issuer) {
    return {
      exitCode: fail(client, json, {
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message:
          'An OIDC policy needs the issuer of the tokens it trusts. Pass --issuer <URL>.',
        next: [step(client, [subcommand, '--help'], 'See all options')],
      }),
    };
  }
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    return {
      exitCode: usageError(
        client,
        json,
        `--issuer must be a URL, such as https://token.actions.githubusercontent.com. Got "${issuer}".`,
        subcommand
      ),
    };
  }
  if (url.protocol !== 'https:' || url.search || url.hash) {
    return {
      exitCode: usageError(
        client,
        json,
        '--issuer must be an https:// URL without a query string or fragment.',
        subcommand
      ),
    };
  }
  return issuer;
}

export interface AccessInput {
  commands?: string[];
  access?: string;
  projects?: string[];
  allProjects?: boolean;
}

/** The part of a request body that says what the policy allows. */
export interface AccessBody {
  commands?: string[];
  permissions?: string[];
}

/**
 * Checks that each access option belongs to the app, and builds the request's
 * `commands` or `permissions`. `required` makes the app's own access option
 * mandatory, as on `create`.
 */
export function readAccess(
  client: Client,
  json: boolean,
  app: OidcPolicyApp,
  input: AccessInput,
  { required, subcommand }: { required: boolean; subcommand: string }
): Result<AccessBody> {
  const notFor = (option: string, only: string) => ({
    exitCode: usageError(
      client,
      json,
      `${option} is only for ${only} OIDC policies. This one is for ${app.name}.`,
      subcommand
    ),
  });
  const commands = input.commands ?? [];

  if (app.slug !== 'vercel-cli' && commands.length > 0) {
    return notFor('--command', 'vercel-cli');
  }
  if (app.slug !== 'vercel-container-registry' && input.access !== undefined) {
    return notFor('--access', 'vercel-container-registry');
  }
  if (
    app.slug === 'turborepo-cli' &&
    ((input.projects?.length ?? 0) > 0 || input.allProjects)
  ) {
    return {
      exitCode: usageError(
        client,
        json,
        'Turborepo CLI OIDC policies apply to the whole team, so they take no --project.',
        subcommand
      ),
    };
  }

  switch (app.slug) {
    case 'vercel-cli':
      if (commands.length > 0) return { commands };
      if (required) {
        return {
          exitCode: fail(client, json, {
            reason: AGENT_REASON.MISSING_ARGUMENTS,
            message:
              'A Vercel CLI OIDC policy needs at least one command. Pass --command <COMMAND>, such as --command deploy.',
            next: [step(client, [subcommand, '--help'], 'See all options')],
          }),
        };
      }
      return {};
    case 'vercel-container-registry': {
      if (input.access === undefined) {
        return required ? { permissions: [VCR_ACCESS_PERMISSIONS.read] } : {};
      }
      if (!VCR_ACCESS_LEVELS.includes(input.access)) {
        return {
          exitCode: usageError(
            client,
            json,
            `--access must be read or read-write. Got "${input.access}".`,
            subcommand
          ),
        };
      }
      return {
        permissions: [VCR_ACCESS_PERMISSIONS[input.access as VcrAccess]],
      };
    }
    default:
      return required ? { permissions: ['*'] } : {};
  }
}

/** Resolves `--project` names and IDs to project IDs on the current team. */
export async function resolveProjectIds(
  client: Client,
  json: boolean,
  projects: string[]
): Promise<Result<string[]>> {
  const ids: string[] = [];
  for (const nameOrId of projects) {
    const project = await getProjectByNameOrId(client, nameOrId);
    if (project instanceof ProjectNotFound) {
      return {
        exitCode: fail(client, json, {
          reason: AGENT_REASON.NOT_FOUND,
          message: `Couldn't find project ${nameOrId} on this team.`,
        }),
      };
    }
    if (!ids.includes(project.id)) ids.push(project.id);
  }
  return ids;
}
