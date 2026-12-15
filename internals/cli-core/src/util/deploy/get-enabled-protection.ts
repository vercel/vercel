import type { Project } from '@vercel-internals/types';
import type Client from '../client';
import output from '../../output-manager';
import { getProductionUrl } from './get-production-url';

const PROTECTION_METHODS = [
  {
    setting: 'ssoProtection',
    id: 'vercel_authentication',
    name: 'Vercel Authentication',
  },
  {
    setting: 'passwordProtection',
    id: 'password',
    name: 'Password Protection',
  },
] as const;

/**
 * Vercel Passport also asks a visitor to sign in before the deployment
 * loads. A team can set it as the default for its projects, with Vercel
 * Authentication and Password Protection off. Only a caller that asks for
 * it gets it: `dev --tunnel` and `tunnel` accept only the methods above.
 */
const PASSPORT_METHOD = {
  setting: 'passport',
  id: 'passport',
  name: 'Vercel Passport',
} as const;

export type ProtectionMethod =
  | (typeof PROTECTION_METHODS)[number]
  | typeof PASSPORT_METHOD;

export type EnabledProtection = ProtectionMethod & {
  /** Which URLs the method covers, such as `all` or `all_except_custom_domains`. */
  deploymentType?: string;
};

interface ReadProtectionOptions {
  /** Also report Vercel Passport. */
  passport?: boolean;
}

/**
 * The Deployment Protection methods turned on for a project, or null when the
 * settings could not be read. Never throws, so it can't fail a deploy.
 */
export async function getEnabledProtection(
  client: Client,
  project: Pick<Project, 'id' | 'accountId'>,
  /** The project as already read from the API in this run; skips the fetch. */
  fetchedProject?: object,
  options?: ReadProtectionOptions
): Promise<EnabledProtection[] | null> {
  try {
    const settings =
      fetchedProject ??
      (await client.fetch<Record<string, unknown>>(
        `/v9/projects/${encodeURIComponent(project.id)}`,
        { accountId: project.accountId }
      ));
    return readEnabledProtection(settings, options);
  } catch (err) {
    output.debug(`Could not read Deployment Protection settings: ${err}`);
    return null;
  }
}

/** The Deployment Protection methods turned on in fetched project settings. */
export function readEnabledProtection(
  settings: object,
  { passport = false }: ReadProtectionOptions = {}
): EnabledProtection[] {
  const values = settings as Record<string, unknown>;
  const methods: readonly ProtectionMethod[] = passport
    ? [...PROTECTION_METHODS, PASSPORT_METHOD]
    : PROTECTION_METHODS;
  return methods
    .filter(method => values[method.setting])
    .map(method => ({
      ...method,
      deploymentType: readDeploymentType(values[method.setting]),
    }));
}

function readDeploymentType(setting: unknown): string | undefined {
  if (setting && typeof setting === 'object' && 'deploymentType' in setting) {
    const { deploymentType } = setting as { deploymentType: unknown };
    return typeof deploymentType === 'string' ? deploymentType : undefined;
  }
  return undefined;
}

/**
 * Scopes that leave a project's production domains public: Standard
 * Protection (`all_except_custom_domains`), legacy Standard Protection
 * (`prod_deployment_urls_and_all_previews`), and legacy Only Preview
 * Deployments (`preview`). Only All Deployments (`all`) protects them.
 */
const PRODUCTION_DOMAINS_PUBLIC = new Set([
  'all_except_custom_domains',
  'prod_deployment_urls_and_all_previews',
  'preview',
]);

/**
 * Legacy Only Preview Deployments (`preview`) leaves every production
 * deployment public, including its generated deployment URL.
 */
const PRODUCTION_DEPLOYMENTS_PUBLIC = new Set(['preview']);

/**
 * The methods that protect the URL people open after this deploy: the
 * production domain when one was assigned, otherwise the deployment URL
 * (previews, and production with `--skip-domain`, `--no-wait`, or a failed
 * alias). Standard Protection leaves production domains public but still
 * protects a production deployment's generated URL. An unknown scope counts
 * as protecting, so the notice errs toward pointing to `vercel curl`.
 */
export function getProtectionForDeployment(
  methods: EnabledProtection[] | null | undefined,
  deployment: Parameters<typeof getProductionUrl>[0]
): EnabledProtection[] {
  if (!methods) return [];
  if (deployment.target !== 'production') return methods;
  const publicScopes = getProductionUrl(deployment)
    ? PRODUCTION_DOMAINS_PUBLIC
    : PRODUCTION_DEPLOYMENTS_PUBLIC;
  return methods.filter(
    method => !method.deploymentType || !publicScopes.has(method.deploymentType)
  );
}

/**
 * The methods that protect a hostname assigned to one deployment with
 * `alias set` that is not one of the project's domains. Such an alias is
 * protected like the deployment's generated URL, so Standard Protection
 * covers it even on a production deployment.
 */
export function getProtectionForDeploymentAlias(
  methods: EnabledProtection[] | null | undefined,
  deployment: { target?: string | null }
): EnabledProtection[] {
  if (!methods) return [];
  if (deployment.target !== 'production') return methods;
  return methods.filter(
    method =>
      !method.deploymentType ||
      !PRODUCTION_DEPLOYMENTS_PUBLIC.has(method.deploymentType)
  );
}

/**
 * The methods that protect the project's production domains. Only All
 * Deployments (`all`), or an unknown scope, covers them.
 */
export function getProtectionForProductionDomain(
  methods: EnabledProtection[] | null | undefined
): EnabledProtection[] {
  return (methods ?? []).filter(
    method =>
      !method.deploymentType ||
      !PRODUCTION_DOMAINS_PUBLIC.has(method.deploymentType)
  );
}
