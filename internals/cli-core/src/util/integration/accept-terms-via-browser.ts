import open from 'open';
import output from '../../output-manager';
import sleep from '../sleep';
import type Client from '../client';
import {
  buildCommandWithGlobalFlags,
  buildIntegrationCommandTailFromArgv,
  outputActionRequired,
  shouldEmitNonInteractiveCommandError,
} from '../agent-output';
import { AGENT_REASON } from '../agent-output-constants';
import { packageName } from '../pkg-name';
import { fetchInstallations } from './fetch-installations';
import {
  getMarketplacePolicyLinks,
  supportsYesForTermAcceptance,
} from './prompt-for-terms';
import type { Integration, IntegrationInstallation } from './types';

const POLL_INTERVAL_MS = 2000;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

export async function acceptTermsViaBrowser(
  client: Client,
  integration: Integration,
  teamId: string,
  teamSlug: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<IntegrationInstallation | null> {
  const url = new URL(
    `https://vercel.com/${encodeURIComponent(teamSlug)}/~/integrations/accept-terms/${encodeURIComponent(integration.slug)}`
  );
  url.searchParams.set('source', 'cli');

  // Non-interactive mode (AI agent): emit structured action_required payload
  // and exit 1. Done before opening a browser so AI agents / CI don't spawn
  // one they have no way to interact with.
  if (shouldEmitNonInteractiveCommandError(client)) {
    const tail = buildIntegrationCommandTailFromArgv(client.argv);
    const canAcceptInCli =
      supportsYesForTermAcceptance(integration.slug) &&
      !integration.capabilities?.requiresBrowserInstall;
    const next = [
      {
        command: buildCommandWithGlobalFlags(client.argv, tail, packageName, {
          prependGlobalFlags: true,
        }),
        when: canAcceptInCli
          ? 'Retry install after terms are accepted'
          : 'Retry install after terms are accepted (browser or dashboard)',
      },
    ];
    if (canAcceptInCli) {
      next.unshift({
        command: buildCommandWithGlobalFlags(
          client.argv,
          `integration accept-terms ${integration.slug} --yes`,
          packageName,
          { prependGlobalFlags: true }
        ),
        when: 'Accept terms after reviewing policy_links',
      });
    }
    outputActionRequired(
      client,
      {
        status: 'action_required',
        reason: AGENT_REASON.INTEGRATION_TERMS_ACCEPTANCE_REQUIRED,
        message: canAcceptInCli
          ? `Installing ${integration.slug} requires accepting its Marketplace terms.`
          : `Accept marketplace terms for "${integration.name}" in your browser before this install can finish. Open verification_uri to start. This command does not wait for acceptance in non-interactive mode.`,
        verification_uri: url.href,
        policy_links: getMarketplacePolicyLinks(integration),
        userActionRequired: canAcceptInCli ? undefined : true,
        hint: canAcceptInCli
          ? 'Review policy_links, then run the commands in next[] in order. If you passed --token, set VERCEL_TOKEN to use the same credentials.'
          : `Read policy_links, complete verification_uri in the browser, then retry install from next[]. Confirm with ${packageName} integration installations.`,
        next,
      },
      1
    );
  }

  output.log(
    'Opening browser for terms acceptance. Accept the terms to continue...'
  );
  output.log(`Visit this URL if the browser does not open: ${url.href}`);
  try {
    await open(url.href);
  } catch (err) {
    output.debug(`Failed to open browser: ${err}`);
  }

  output.spinner('Waiting for terms acceptance in browser...');

  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);

    try {
      const installations = await fetchInstallations(client, integration);
      const teamInstallation = installations.find(
        i => i.ownerId === teamId && i.installationType === 'marketplace'
      );

      if (teamInstallation) {
        output.stopSpinner();
        output.success('Terms accepted in browser.');
        return teamInstallation;
      }
    } catch (error) {
      output.debug(`Polling error (will retry): ${error}`);
    }
  }

  output.stopSpinner();
  output.error(
    'Timed out waiting for terms acceptance. Please try again and accept terms in the browser within 5 minutes.'
  );
  return null;
}
