import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/util/agent-output', () => ({
  withGlobalFlags: (_client: unknown, template: string) => `vercel ${template}`,
}));
vi.mock('../../../../src/output-manager', () => ({
  default: { print: vi.fn(), error: vi.fn() },
}));

import output from '../../../../src/output-manager';
import {
  getBlockedDeploymentDetails,
  getBlockedDeploymentMessage,
  getBlockedDeploymentNext,
  printBlockedDeployment,
} from '../../../../src/util/deploy/blocked-deployment';
import type Client from '../../../../src/util/client';

const client = {
  argv: ['node', 'vercel', 'deploy', '--yes'],
  config: { currentTeam: 'team_linked' },
  savedTeam: 'team_saved',
} as unknown as Client;

const teamAccessBlock = {
  id: 'dpl_blocked',
  readyState: 'BLOCKED' as const,
  seatBlock: { blockCode: 'TEAM_ACCESS_REQUIRED' },
};

const commitAuthorBlock = {
  id: 'dpl_blocked',
  readyState: 'BLOCKED' as const,
  seatBlock: { blockCode: 'COMMIT_AUTHOR_REQUIRED' },
};

// A Deployment Policy block, like a team that doesn't allow CLI deployments.
// The API sets no `seatBlock` for it.
const policyBlock = {
  id: 'dpl_blocked',
  readyState: 'BLOCKED' as const,
  readyStateReason:
    'CLI deployments are not allowed for production on this project.',
  errorLink:
    'https://vercel.com/docs/deployments/deployment-policy#deployment-sources',
};

function printed() {
  return vi
    .mocked(output.print)
    .mock.calls.map(call => call[0])
    .join('');
}

describe('blocked deployment recovery', () => {
  beforeEach(() => {
    vi.mocked(output.print).mockClear();
    vi.mocked(output.error).mockClear();
  });

  it('binds the agent invite command to the deployment team', () => {
    expect(getBlockedDeploymentNext(client, teamAccessBlock)[0].command).toBe(
      'vercel teams invite <EMAIL> --scope team_linked'
    );
  });

  it('binds the human invite command to the deployment team', () => {
    printBlockedDeployment(client, teamAccessBlock);
    expect(printed()).toContain(
      'vercel teams invite <EMAIL> --scope team_linked'
    );
  });

  it('does not suggest an invite for a policy block', () => {
    const next = getBlockedDeploymentNext(client, policyBlock, 'vercel deploy');
    expect(next.map(step => step.command)).toEqual([
      'vercel inspect dpl_blocked',
      'vercel deploy',
    ]);
    for (const step of next) {
      expect(step.command).not.toContain('teams invite');
      expect(step.command).not.toContain('redeploy');
    }

    printBlockedDeployment(client, policyBlock, 'acme');
    const text = printed();
    expect(text).not.toContain('teams invite');
    expect(text).not.toContain('commit author');
    expect(text).toContain(policyBlock.readyStateReason);
    expect(text).toContain(policyBlock.errorLink);
    expect(vi.mocked(output.error)).toHaveBeenCalledWith(
      "Can't build deployment dpl_blocked. Deployment was blocked."
    );
    expect(getBlockedDeploymentDetails(policyBlock, 'acme')).toEqual({
      readyStateReason: policyBlock.readyStateReason,
      errorLink: policyBlock.errorLink,
      blockCode: null,
      teamMembersUrl: null,
    });
  });

  it('does not suggest an invite when the commit author has no Vercel account', () => {
    const next = getBlockedDeploymentNext(
      client,
      commitAuthorBlock,
      'vercel deploy'
    );
    expect(next.map(step => step.command)).toEqual(['vercel deploy']);
    expect(getBlockedDeploymentMessage(commitAuthorBlock)).toBe(
      "Can't build deployment dpl_blocked. Vercel couldn't match the commit author to a Vercel account."
    );

    printBlockedDeployment(client, commitAuthorBlock, 'acme');
    expect(printed()).not.toContain('teams invite');
  });

  it('adds no deploy step without a retry command', () => {
    expect(
      getBlockedDeploymentNext(client, policyBlock).map(step => step.command)
    ).toEqual(['vercel inspect dpl_blocked']);
  });
});
