import { spawn } from 'child_process';
import type { ProjectLinked } from '@vercel-internals/types';
import type Client from '../../util/client';
import { curlCommand } from './command';
import output from '../../output-manager';
import cmd from '../../util/output/cmd';
import { helpCommand } from '../../util/output/help-format';
import { createHelpTheme } from '../../util/output/help-theme';
import {
  CONTROL_CHARACTERS,
  FORMAT_CHARACTERS,
} from '../../util/output/remote-text';
import { getCommandName } from '../../util/pkg-name';
import {
  getProtectionForProductionDomain,
  readEnabledProtection,
} from '../../util/deploy/get-enabled-protection';
import toHost from '../../util/to-host';
import {
  CURL_SHORT_OPTIONS_WITH_VALUE,
  redactCurlArgs,
  requoteArgs,
} from './utils';
import { CurlTelemetryClient } from '../../util/telemetry/commands/curl';
import {
  getDeploymentUrlAndToken,
  getFullUrlAndToken,
  setupCurlLikeCommand,
} from './shared';
import { trace } from './trace';
import { traceCurl } from '../../util/telemetry/request-trace';

export default async function curl(client: Client): Promise<number> {
  return runCurl(client, {});
}

/**
 * Shared execution for `vercel curl` and its aliases (e.g. `vercel traces
 * create`). Handles argument setup, URL/token resolution, and either spawning
 * curl directly or running the `--trace` capture flow.
 *
 * `forceTrace` makes the trace flow run regardless of the `--trace` flag, which
 * is how `traces create` aliases `curl --trace`. `args` overrides the parsed
 * argument list (post `argv.slice(2)`); callers like `traces create` pass the
 * args with their own subcommand prefix already stripped.
 */
export async function runCurl(
  client: Client,
  { forceTrace = false, args }: { forceTrace?: boolean; args?: string[] }
): Promise<number> {
  const telemetryClient = new CurlTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const setup = setupCurlLikeCommand(client, curlCommand, telemetryClient, {
    allowFullUrl: true,
    args,
  });

  if (typeof setup === 'number') {
    return setup;
  }

  const {
    path,
    isFullUrl,
    deploymentFlag,
    protectionBypassFlag,
    toolFlags,
    json: jsonFlag,
  } = setup;

  const unsupportedFlag = toolFlags.find(escapesRedirectLimit);
  if (unsupportedFlag) {
    output.error(
      `${cmd(unsupportedFlag)} is not supported by ${getCommandName('curl')}.`
    );
    return 2;
  }

  const traceFlag = forceTrace || setup.trace;

  const result = isFullUrl
    ? await getFullUrlAndToken(client, path, protectionBypassFlag)
    : await getDeploymentUrlAndToken(client, 'curl', path, {
        deploymentFlag,
        protectionBypassFlag,
        autoConfirm: setup.yes,
        resolveProjectForTrace: traceFlag,
      });

  if (typeof result === 'number') {
    return result;
  }

  const { fullUrl, deploymentProtectionToken } = result;

  if (deploymentProtectionToken) {
    const secondDestination = toolFlags.find(isSecondDestination);
    if (secondDestination) {
      output.error(
        `${nameSecondDestination(secondDestination)} would be a second ` +
          'destination, and every destination receives the Deployment ' +
          'Protection header. Pass one URL per request.'
      );
      return 2;
    }
  }

  if (
    (deploymentProtectionToken || traceFlag) &&
    (hasAdditionalDestination(toolFlags) || toolFlags.some(reroutesRequest))
  ) {
    output.error(
      `${getCommandName('curl')} sends a bypass secret or trace cookie to one URL per run. Run it once per URL.`
    );
    return 2;
  }

  const curlFlags = [...toolFlags];

  if (deploymentProtectionToken) {
    curlFlags.unshift(
      '--header',
      `x-vercel-protection-bypass: ${deploymentProtectionToken}`
    );
    // curl resends custom headers to any host it is redirected to.
    curlFlags.push('--max-redirs', '0');
  }

  curlFlags.unshift('--url', fullUrl);

  if (traceFlag) {
    return trace(client, {
      fullUrl,
      link: result.link ?? null,
      curlFlags,
      json: jsonFlag,
      yes: setup.yes,
      telemetry: telemetryClient,
    });
  }

  output.debug(
    `Executing: curl ${redactCurlArgs(curlFlags).map(requoteArgs).join(' ')}`
  );

  if (deploymentProtectionToken && bypassesProtection(result.link, fullUrl)) {
    output.warning(
      "This request bypasses Deployment Protection, so its response doesn't show whether the URL is public."
    );
    const hint = helpCommand(
      `curl ${shellQuote(encodeHiddenCharacters(fullUrl))}`,
      [],
      createHelpTheme(client.stderr)
    );
    output.print(`\n  To check public access:\n${hint}\n`);
  }

  return new Promise<number>(resolve => {
    const finishTrace = traceCurl(
      client.telemetryEventStore.enabled ? client.rootSpan : undefined
    );
    const curlProcess = spawn('curl', curlFlags, {
      stdio: 'inherit',
      shell: false,
    });

    curlProcess.on('error', (err: Error) => {
      finishTrace(1);
      if ('code' in err && err.code === 'ENOENT') {
        output.error('curl command not found. Please install curl.');
        resolve(1);
      } else {
        output.error(`Failed to execute curl: ${err.message}`);
        resolve(1);
      }
    });

    curlProcess.on('close', (code: number | null) => {
      finishTrace(code);
      resolve(code ?? 1);
    });
  });
}

/**
 * Whether the bypass secret gets the request past protection that would
 * otherwise apply to the URL. Standard Protection leaves the production domain
 * public, so the secret changes nothing there. Any other URL counts as
 * protected whenever protection is on, and so does an unknown project.
 */
function bypassesProtection(link: ProjectLinked | null, url: string): boolean {
  if (!link) return true;
  const methods = readEnabledProtection(link.project);
  const productionDomain = link.project.targets?.production?.alias?.[0];
  const protecting =
    productionDomain && toHost(url).toLowerCase() === productionDomain
      ? getProtectionForProductionDomain(methods)
      : methods;
  return protecting.length > 0;
}

const CURL_REROUTE_OPTIONS = new Set([
  '--connect-to',
  '--resolve',
  '--proxy',
  '--proxy1.0',
  '--preproxy',
  '--socks4',
  '--socks4a',
  '--socks5',
  '--socks5-hostname',
  '--doh-url',
  '--dns-servers',
]);

function reroutesRequest(flag: string): boolean {
  if (flag.startsWith('--')) {
    return CURL_REROUTE_OPTIONS.has(flag.split('=')[0]);
  }
  if (!flag.startsWith('-')) return false;
  for (const option of flag.slice(1)) {
    if (option === 'x') return true;
    if (CURL_SHORT_OPTIONS_WITH_VALUE.includes(option)) return false;
  }
  return false;
}

const CURL_LONG_OPTIONS_WITH_VALUE = new Set([
  '--cacert',
  '--capath',
  '--cert',
  '--connect-timeout',
  '--connect-to',
  '--cookie',
  '--cookie-jar',
  '--data',
  '--data-binary',
  '--data-raw',
  '--data-urlencode',
  '--dump-header',
  '--form',
  '--form-string',
  '--header',
  '--json',
  '--key',
  '--max-redirs',
  '--max-time',
  '--netrc-file',
  '--output',
  '--output-dir',
  '--proxy',
  '--range',
  '--referer',
  '--request',
  '--resolve',
  '--stderr',
  '--trace',
  '--trace-ascii',
  '--upload-file',
  '--user',
  '--user-agent',
  '--write-out',
]);

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const HOSTNAME_URL =
  /^(?:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}\.?(?::\d+)?|localhost(?::\d+)?|(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?|\[[0-9a-f:.]+\])(?:[/?#]\S*)?$/i;

function takesNextArgument(flag: string): boolean {
  if (flag.startsWith('--')) {
    return !flag.includes('=') && CURL_LONG_OPTIONS_WITH_VALUE.has(flag);
  }
  if (!flag.startsWith('-') || flag.length < 2) return false;
  for (let i = 1; i < flag.length; i++) {
    if (!CURL_SHORT_OPTIONS_WITH_VALUE.includes(flag[i])) continue;
    return i === flag.length - 1;
  }
  return false;
}

// curl sends a transfer-wide header to every URL in one invocation.
function hasAdditionalDestination(flags: string[]): boolean {
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    if (flag === '--url' || flag.startsWith('--url=')) return true;
    if (flag.startsWith('-')) continue;
    if (takesNextArgument(flags[i - 1] ?? '')) continue;
    if (URL_SCHEME.test(flag) || HOSTNAME_URL.test(flag)) return true;
  }
  return false;
}

/** Tokens that make curl request another URL beside our `--url`. */
function isSecondDestination(arg: string): boolean {
  return (
    arg === '--url' || arg.startsWith('--url=') || /^https?:\/\//i.test(arg)
  );
}

/**
 * Names the argument in an error message. A URL can contain credentials, a
 * path, and a query. Only its origin is safe to print.
 */
function nameSecondDestination(arg: string): string {
  if (arg === '--url' || arg.startsWith('--url=')) return cmd('--url');
  try {
    return cmd(new URL(arg).origin);
  } catch {
    return 'A second URL';
  }
}

// These start a new transfer or end option parsing, so the trailing --max-redirs 0 would not apply.
function escapesRedirectLimit(flag: string): boolean {
  if (flag === '--' || flag === '--next' || flag === '--config') return true;
  if (!flag.startsWith('-') || flag.startsWith('--')) return false;
  for (const option of flag.slice(1)) {
    if (option === ':' || option === 'K') return true;
    if (CURL_SHORT_OPTIONS_WITH_VALUE.includes(option)) return false;
  }
  return false;
}

// The help renderer strips control and format characters (such as U+200D in a
// joined emoji). Percent-encode them so the printed URL requests the same target.
function encodeHiddenCharacters(url: string): string {
  return url
    .replace(CONTROL_CHARACTERS, encodeURIComponent)
    .replace(FORMAT_CHARACTERS, encodeURIComponent);
}

function shellQuote(value: string): string {
  return /^[\w./:@%+=,-]+$/.test(value)
    ? value
    : `'${value.replace(/'/g, `'\\''`)}'`;
}
