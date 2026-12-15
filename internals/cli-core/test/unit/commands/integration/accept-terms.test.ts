import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import integrationCommand from '../../../../src/commands/integration';
import { client } from '../../../mocks/client';
import { useIntegration } from '../../../mocks/integration';
import { type Team, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

describe('integration', () => {
  describe('accept-terms', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    let team: Team;

    beforeEach(() => {
      useUser();
      const teams = useTeams('team_dummy');
      team = Array.isArray(teams) ? teams[0] : teams.teams[0];
      team.slug = 'mock-team';
      client.config.currentTeam = team.id;
    });

    it('rejects non-interactive mode for terms acceptance', async () => {
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);

      const { installRequestBodies } = useIntegration({
        withInstallation: false,
        ownerId: team.id,
      });

      client.nonInteractive = true;
      client.setArgv(
        'integration',
        'accept-terms',
        'acme',
        '--non-interactive'
      );
      await expect(integrationCommand(client)).rejects.toThrow('exit:1');

      expect(installRequestBodies).toHaveLength(0);

      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload.status).toBe('error');
      expect(payload.reason).toBe('integration_terms_acceptance_required');
      expect(payload.hint).toBe(
        'Open the policy links, then run `vercel integration accept-terms acme` interactively.'
      );
      expect(payload).not.toHaveProperty('next');
      expect(payload.policy_links?.marketplace_addendum).toMatch(
        /integration-marketplace-end-users-addendum/
      );
    });

    it.each([
      false,
      true,
    ])('suggests explicit Neon acceptance when prompts are unavailable (agent: %s)', async isAgent => {
      const { installRequestBodies } = useIntegration({
        withInstallation: false,
        ownerId: team.id,
      });
      client.stdin.isTTY = isAgent;
      client.isAgent = isAgent;
      client.nonInteractive = false;
      client.setArgv(
        '--scope',
        team.slug,
        'integration',
        'accept-terms',
        'neon'
      );

      expect(await integrationCommand(client)).toBe(1);
      expect(installRequestBodies).toHaveLength(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `vercel --scope ${team.slug} integration accept-terms neon --yes`
      );
      expect(stderr).not.toContain('Run this command in a TTY');
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('suggests the same explicit Neon acceptance with --non-interactive', async () => {
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);
      const { installRequestBodies } = useIntegration({
        withInstallation: false,
        ownerId: team.id,
      });
      client.stdin.isTTY = false;
      client.setArgv(
        '--scope',
        team.slug,
        'integration',
        'accept-terms',
        'neon',
        '--non-interactive'
      );

      await expect(integrationCommand(client)).rejects.toThrow('exit:1');
      expect(installRequestBodies).toHaveLength(0);
      const payload = JSON.parse(client.stdout.getFullOutput());
      const command = `vercel --scope ${team.slug} --non-interactive integration accept-terms neon --yes`;
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'integration_terms_acceptance_required',
        hint: expect.stringContaining(command),
        next: [{ command }],
        policy_links: { marketplace_addendum: expect.any(String) },
      });
      expect(payload.message).not.toContain('interactive terminal');
    });

    it('is a no-op when installation already exists', async () => {
      useIntegration({
        withInstallation: true,
        ownerId: team.id,
      });

      client.nonInteractive = true;
      client.setArgv(
        'integration',
        'accept-terms',
        'acme',
        '--non-interactive'
      );

      const code = await integrationCommand(client);
      expect(code).toBe(0);
      const out = JSON.parse(client.stdout.getFullOutput().trim());
      expect(out.alreadyInstalled).toBe(true);
    });

    it('rejects aws-apg when browser install is required', async () => {
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);

      useIntegration({
        withInstallation: false,
        ownerId: team.id,
      });

      client.nonInteractive = true;
      client.setArgv(
        'integration',
        'accept-terms',
        'aws-apg',
        '--non-interactive'
      );

      await expect(integrationCommand(client)).rejects.toThrow('exit:2');
      const errPayload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(errPayload.message).toMatch(/browser/);
    });

    it('rejects --yes for integrations other than neon', async () => {
      const { installRequestBodies } = useIntegration({
        withInstallation: false,
        ownerId: team.id,
      });

      client.setArgv('integration', 'accept-terms', 'acme', '--yes');
      const code = await integrationCommand(client);

      expect(code).toBe(2);
      expect(installRequestBodies).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain(
        'The --yes option is not supported for integration "acme"'
      );
    });

    it('accepts terms with --yes for neon in non-interactive mode', async () => {
      const { installRequestBodies } = useIntegration({
        withInstallation: false,
        ownerId: team.id,
      });

      client.stdin.isTTY = false;
      client.setArgv(
        '--token',
        'mocktoken000123',
        '--scope',
        team.slug,
        '--non-interactive',
        'integration',
        'accept-terms',
        'neon',
        '--yes'
      );

      const code = await integrationCommand(client);
      expect(code).toBe(0);
      expect(installRequestBodies).toHaveLength(1);
      expect(installRequestBodies[0]).toMatchObject({
        acceptedPolicies: { toc: expect.any(String) },
      });

      const out = JSON.parse(client.stdout.getFullOutput().trim());
      expect(out).toMatchObject({ integration: 'neon', installed: true });
    });

    describe('--help', () => {
      it('tracks telemetry', async () => {
        client.setArgv('integration', 'accept-terms', '--help');
        const code = await integrationCommand(client);
        expect(code).toBe(0);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'flag:help',
            value: 'integration:accept-terms',
          },
        ]);
      });
    });
  });
});
