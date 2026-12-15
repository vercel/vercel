import type { Deployment } from '@vercel-internals/types';
import type Client from '../client';
import output from '../../output-manager';
import cmd from '../output/cmd';
import { withGlobalFlags } from '../agent-output';
import { isAPIError } from '../errors-ts';
import { getProjectDomain } from '../projects/get-project-domain';
import {
  getProtectionForDeploymentAlias,
  getProtectionForProductionDomain,
  readEnabledProtection,
} from '../deploy/get-enabled-protection';

const PROJECT_NAME = /^[a-z0-9._-]{1,100}$/;

/**
 * `alias set` on a production deployment is often meant as "make this
 * hostname the project's production URL", but an alias that is not one of the
 * project's domains doesn't do that: it never follows later production
 * deployments, and for a `vercel.app` hostname Deployment Protection treats it
 * like the deployment's generated URL, so Standard Protection puts it behind
 * sign-in. Says so, with the `domains add` command that makes it a production
 * domain. Never throws: when a lookup fails, it prints nothing.
 */
export async function warnIfDeploymentOnlyAlias(
  client: Client,
  deployment: Pick<Deployment, 'projectId' | 'target'> | null,
  host: string
): Promise<void> {
  const projectId = deployment?.projectId;
  if (
    !deployment ||
    deployment.target !== 'production' ||
    !projectId ||
    !host.includes('.')
  ) {
    return;
  }

  try {
    // Both lookups use the current scope, like the alias request, so a
    // project the scope can't read prints nothing.
    const [existing, project] = await Promise.all([
      getProjectDomain(client, projectId, host),
      client.fetch<Record<string, unknown>>(
        `/v9/projects/${encodeURIComponent(projectId)}`
      ),
    ]);
    if (!isAPIError(existing) || existing.status !== 404) {
      return;
    }

    const projectName =
      typeof project.name === 'string' && PROJECT_NAME.test(project.name)
        ? project.name
        : projectId;
    const methods = readEnabledProtection(project);
    // Only confirmed for `vercel.app` hostnames: Standard Protection
    // (`all_except_custom_domains`) may leave a custom domain public even
    // when it is only a deployment alias.
    const protecting = host.endsWith('.vercel.app')
      ? getProtectionForDeploymentAlias(methods, deployment)
      : [];
    // Standard Protection leaves production domains public, so adding the
    // hostname to the project also makes it public.
    const publicAsDomain =
      protecting.length > 0 &&
      getProtectionForProductionDomain(methods).length === 0;

    const lines = [
      `${host} is assigned to this deployment only, so it won't follow future production deployments.`,
    ];
    if (protecting.length) {
      lines.push(
        `Deployment Protection (${protecting.map(m => m.name).join(', ')}) covers it, so it isn't public.`
      );
    }
    output.warning(lines.join('\n'));
    output.print(
      `\n  To make it ${publicAsDomain ? 'public and ' : ''}follow production, add it to project ${projectName}:\n    ${cmd(withGlobalFlags(client, `domains add ${host} ${projectName}`))}\n`
    );
  } catch (err) {
    output.debug(`Could not check whether ${host} is a project domain: ${err}`);
  }
}
