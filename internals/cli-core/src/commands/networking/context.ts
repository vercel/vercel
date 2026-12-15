import { writeJsonResult } from '../../util/json-output';
import { privateLinkFetch } from './endpoints';
import output from '../../output-manager';
import type { Action } from './shared';
import { formatContext } from './format';

const incompatibleRegionReason = [
  'This region uses an older Advanced Networking configuration and requires an update to use AWS PrivateLink.',
  "In the dashboard, open the project's Settings > Networking > Advanced Networking > AWS PrivateLink and choose Update Regions.",
  'Add the new Static IPs to your allowlist, then redeploy.',
].join(' ');

export interface NetworkContext {
  teamId: string;
  networkId: string;
  name: string;
  vercelRegion: string | null;
  status: string | null;
  awsAccountId: string | null;
  awsRegion: string | null;
  teamPrincipalRoleArn: string | null;
}

export interface ProjectRegion {
  configurationId: string;
  vercelRegion: string | null;
  awsAccountId: string | null;
  awsRegion: string | null;
  teamPrincipalRoleArn: string | null;
  sharedTemplateType: string | null;
  compatible: boolean | null;
  compatibilityReason: string | null;
}

export interface ProjectContext {
  teamId: string;
  projectId: string;
  name: string | null;
  staticIpsEnabled: boolean | null;
  regions: ProjectRegion[];
}

interface NetworkMetadata {
  id: string;
  name: string;
  awsAccountId?: string;
  awsRegion?: string;
  region?: string;
  status?: string;
  teamPrincipalRoleArn?: string;
}

interface SharedConfiguration {
  Id: string;
  AWS?: { AccountId?: string; Region?: string };
  dc?: string;
  SharedTemplateType?: string;
  teamPrincipalRoleArn?: string;
}

export default async function context({ client, target, mode }: Action) {
  let result: NetworkContext | ProjectContext;

  if (target.scope === 'network') {
    const network = await privateLinkFetch<NetworkMetadata>(
      client,
      `/v1/connect/networks/${encodeURIComponent(target.id)}`
    );

    result = {
      teamId: target.teamId,
      networkId: network.id,
      name: network.name ?? null,
      vercelRegion: network.region ?? null,
      status: network.status ?? null,
      awsAccountId: network.awsAccountId ?? null,
      awsRegion: network.awsRegion ?? null,
      teamPrincipalRoleArn: network.teamPrincipalRoleArn ?? null,
    };
  } else {
    const configurations = await privateLinkFetch<SharedConfiguration[]>(
      client,
      '/v1/connect/shared-configurations'
    );
    const links = target.project?.connectConfigurations ?? [];
    const regions = [
      ...new Map(
        links.map(link => [link.connectConfigurationId, link])
      ).values(),
    ].map(link => {
      const configuration = configurations.find(
        configuration => configuration.Id === link.connectConfigurationId
      );
      const template = configuration
        ? (configuration.SharedTemplateType ?? 'v1')
        : null;

      return {
        configurationId: link.connectConfigurationId,
        vercelRegion: link.dc ?? configuration?.dc ?? null,
        awsAccountId: configuration?.AWS?.AccountId ?? null,
        awsRegion: configuration?.AWS?.Region ?? null,
        teamPrincipalRoleArn: configuration?.teamPrincipalRoleArn ?? null,
        sharedTemplateType: template,
        compatible: template === null ? null : template === 'v2',
        compatibilityReason:
          template !== null && template !== 'v2'
            ? incompatibleRegionReason
            : null,
      };
    });

    result = {
      teamId: target.teamId,
      projectId: target.id,
      name: target.project?.name ?? null,
      staticIpsEnabled: target.project?.staticIps?.enabled ?? null,
      regions,
    };
  }

  if (mode.json) {
    return writeJsonResult(client, { context: result });
  }

  client.stdout.write(`${formatContext(result, mode.columns)}\n`);
  output.print(
    'The AWS service owner must configure service access and any required connection approval or private DNS verification.\n'
  );

  return 0;
}
