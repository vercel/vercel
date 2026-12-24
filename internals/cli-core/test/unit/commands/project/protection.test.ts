import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import project from '../../../../src/commands/project';
import chars from '../../../../src/util/output/chars';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams, type Team } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

describe('project protection (SSO)', () => {
  it('shows protection settings by default', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.setArgv('project', 'protection', 'my-project');
    const exitCode = await project(client);

    expect(exitCode).toBe(0);
    await expect(client.stderr).toOutput('Protection settings');
  });

  it('requires a protection option for action mode', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.setArgv('project', 'protection', 'enable', 'my-project');
    const exitCode = await project(client);

    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput('No protection selected');
  });

  it('disables Vercel Authentication when --vercel-authentication is set', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.scenario.patch('/v9/projects/prj_123', (req, res) => {
      expect(req.body).toEqual({ ssoProtection: null });
      res.json({ id: 'prj_123' });
    });

    client.setArgv(
      'project',
      'protection',
      'disable',
      'my-project',
      '--vercel-authentication'
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(0);
    await expect(client.stderr).toOutput('Deployment protection disabled');
  });

  it.each([
    '--yes',
    '-y',
  ])('accepts %s on disable without prompting', async flag => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    const confirm = vi.spyOn(client.input, 'text');
    client.scenario.patch('/v9/projects/prj_123', (req, res) => {
      expect(req.body).toEqual({ ssoProtection: null });
      res.json({ id: 'prj_123' });
    });

    client.setArgv(
      'project',
      'protection',
      'disable',
      'my-project',
      '--vercel-authentication',
      flag
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(0);
    expect(confirm).not.toHaveBeenCalled();
    await expect(client.stderr).toOutput('Deployment protection disabled');
    expect(client.stderr.getFullOutput()).not.toContain(
      'unknown or unexpected option'
    );
    confirm.mockRestore();
  });

  it('returns JSON for enable with --vercel-authentication', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.scenario.patch('/v9/projects/prj_123', (_req, res) => {
      res.json({ id: 'prj_123' });
    });

    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--vercel-authentication',
      '--format',
      'json'
    );
    const exitCode = await project(client);
    expect(exitCode).toBe(0);

    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out).toMatchObject({
      action: 'enable',
      projectId: 'prj_123',
      projectName: 'my-project',
      ssoProtection: true,
    });
  });

  it('keeps the existing SSO scope when enabling SSO again', async () => {
    const existingProject = {
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      ssoProtection: { deploymentType: 'all' },
    };
    useProject(existingProject);

    client.scenario.patch('/v9/projects/prj_123', (req, res) => {
      expect(req.body).toEqual({
        ssoProtection: { deploymentType: 'all' },
      });
      res.json({ id: 'prj_123' });
    });

    client.setArgv('project', 'protection', 'enable', 'my-project', '--sso');
    expect(await project(client)).toBe(0);
    await expect(client.stderr).toOutput('Deployment protection enabled');
  });

  describe('--non-interactive', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      client.nonInteractive = false;
    });

    it('outputs missing_arguments JSON when enable has no protection flag', async () => {
      useProject({
        ...defaultProject,
        id: 'prj_123',
        name: 'my-project',
      });

      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);

      client.nonInteractive = true;
      client.setArgv(
        'project',
        'protection',
        'enable',
        'my-project',
        '--non-interactive'
      );

      await expect(project(client)).rejects.toThrow('exit:2');

      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'missing_arguments',
      });
      expect(payload.message).toMatch(/No protection selected/);
      expect(
        payload.next?.some((n: { command: string }) =>
          /project protection.*--vercel-authentication/.test(n.command)
        )
      ).toBe(true);
      // Password Protection is bought with `project buy password-protection`.
      expect(payload.message).not.toContain('--password');
      expect(JSON.stringify(payload.next)).not.toContain('--password');
      expect(
        payload.next?.some((n: { command: string }) =>
          /project protection.*--customer-support-code-visibility/.test(
            n.command
          )
        )
      ).toBe(true);
      expect(
        payload.next?.some((n: { command: string }) =>
          /project protection.*--skew/.test(n.command)
        )
      ).toBe(true);
      expect(
        payload.next?.some((n: { command: string }) =>
          /project protection.*--protection-bypass/.test(n.command)
        )
      ).toBe(true);
      expect(
        payload.next?.some((n: { command: string }) =>
          /project protection.*--git-fork-protection/.test(n.command)
        )
      ).toBe(true);
    });

    it('outputs JSON when listing protection settings without --format', async () => {
      useProject({
        ...defaultProject,
        id: 'prj_123',
        name: 'my-project',
      });

      client.nonInteractive = true;
      client.setArgv(
        'project',
        'protection',
        'my-project',
        '--non-interactive'
      );
      const exitCode = await project(client);
      expect(exitCode).toBe(0);
      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload.projectId).toBe('prj_123');
      expect(payload.name).toBe('my-project');
    });
  });
});

describe('project protection (password)', () => {
  afterEach(() => vi.restoreAllMocks());
  const DEPRECATION =
    '`vercel project protection enable --password` is deprecated. Use `vercel project buy password-protection`.';
  const nonGetCalls = (fetch: { mock: { calls: unknown[][] } }) =>
    fetch.mock.calls.filter(([, opts]) => {
      const method = (opts as { method?: string } | undefined)?.method;
      return method && method !== 'GET';
    });

  it.each([
    { tty: true, nonInteractive: false, json: false },
    { tty: false, nonInteractive: false, json: false },
    { tty: false, nonInteractive: false, json: true },
    { tty: true, nonInteractive: true, json: false },
    { tty: false, nonInteractive: true, json: true },
  ])('buys nothing through the deprecated --password with $tty TTY, $nonInteractive non-interactive, $json JSON', async ({
    tty,
    nonInteractive,
    json,
  }) => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    client.stdin.isTTY = tty;
    client.nonInteractive = nonInteractive;
    const fetch = vi.spyOn(client, 'fetch');
    const typed = vi.spyOn(client.input, 'text');
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--password',
      '--protection-password',
      's3cret',
      ...(json ? ['--json'] : []),
      ...(nonInteractive ? ['--non-interactive'] : [])
    );

    expect(await project(client)).toBe(1);
    expect(nonGetCalls(fetch)).toEqual([]);
    // It never asks: the old typed confirmation is gone.
    expect(typed).not.toHaveBeenCalled();
    const buyCommand =
      'vercel project buy password-protection my-project --protection-password <password>';
    if (json || nonInteractive) {
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'deprecated',
        message: expect.stringContaining(
          'no longer buys Password Protection. Nothing was changed.'
        ),
        next: [
          {
            command: expect.stringContaining(buyCommand),
            when: expect.stringContaining('Buy Password Protection'),
          },
        ],
      });
      expect(payload.userActionRequired).toBeUndefined();
      // The warning is skipped with --json so stderr stays clean.
      if (json) {
        expect(client.stderr.getFullOutput()).toBe('');
      } else {
        expect(client.stderr.getFullOutput()).toContain(DEPRECATION);
      }
    } else {
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain(DEPRECATION);
      expect(client.stderr.getFullOutput()).toContain(
        `\`vercel project protection enable --password\` no longer buys Password Protection. Nothing was changed. Run \`${buyCommand}\`.`
      );
    }
    expect(client.stdout.getFullOutput()).not.toContain('s3cret');
    expect(client.stderr.getFullOutput()).not.toContain('s3cret');
    const events = client.telemetryEventStore.readonlyEvents;
    expect(JSON.stringify(events)).not.toContain('s3cret');
    expect(events).toContainEqual(
      expect.objectContaining({
        key: 'output:addon-result',
        value: 'deprecated',
      })
    );
  });

  it.each([
    { tty: true },
    { tty: false },
  ])('does not let --yes buy through the deprecated --password (TTY: $tty)', async ({
    tty,
  }) => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    client.stdin.isTTY = tty;
    const fetch = vi.spyOn(client, 'fetch');
    const typed = vi.spyOn(client.input, 'text');
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--password',
      '--yes'
    );

    expect(await project(client)).toBe(1);
    expect(typed).not.toHaveBeenCalled();
    expect(nonGetCalls(fetch)).toEqual([]);
  });

  it('applies none of the other settings when the deprecated --password is passed', async () => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--password',
      '--vercel-authentication'
    );
    expect(await project(client)).toBe(1);
    expect(nonGetCalls(fetch)).toEqual([]);
  });

  it('names the team that owns the project in the buy command', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      accountId: 'team_owner',
    });
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--password'
    );
    expect(await project(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'Run `vercel project buy password-protection my-project --scope team_owner`.'
    );
  });

  it.each([
    true,
    false,
  ])('updates an existing password without confirmation (TTY: %s)', async tty => {
    const existingProject = {
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      passwordProtection: { deploymentType: 'all' },
    };
    useProject(existingProject);
    client.stdin.isTTY = tty;
    client.nonInteractive = !tty;
    const fetch = vi.spyOn(client, 'fetch');
    const confirm = vi.spyOn(client.input, 'text');
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--password',
      '--protection-password',
      's3cret',
      '--json'
    );
    expect(await project(client)).toBe(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith(
      '/v9/projects/prj_123',
      expect.objectContaining({
        method: 'PATCH',
        body: {
          passwordProtection: {
            deploymentType: 'all',
            password: 's3cret',
          },
        },
      })
    );
    expect(client.stderr.getFullOutput()).not.toContain('can incur charges');
    expect(client.stdout.getFullOutput()).not.toContain('s3cret');
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      passwordProtection: true,
    });
  });

  it('points at the buy command, preserving scope and leaking no secret', async () => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    client.nonInteractive = true;
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--password',
      '--protection-password',
      's3cret',
      '--scope',
      'my-team',
      '--token',
      'secret-token',
      '--non-interactive=true'
    );
    expect(await project(client)).toBe(1);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.next[0].command).toBe(
      'vercel project buy password-protection my-project --protection-password <password> --scope my-team'
    );
    expect(JSON.stringify(payload)).not.toContain('secret-token');
    expect(JSON.stringify(payload)).not.toContain('s3cret');
  });

  it.each([
    ['all', ['--deployment-type', 'all']],
    ['a raw API value', ['--deployment-type', 'all_except_custom_domains']],
  ])('buys nothing and points at the buy command even when --deployment-type (%s) is passed', async (_label, extra) => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    const fetch = vi.spyOn(client, 'fetch');
    client.nonInteractive = true;
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--vercel-authentication',
      '--password',
      ...extra,
      '--non-interactive=true'
    );
    expect(await project(client)).toBe(1);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'deprecated',
    });
    expect(payload.next[0].command).toBe(
      'vercel project buy password-protection my-project'
    );
    expect(nonGetCalls(fetch)).toEqual([]);
  });

  it('can disable Password Protection in non-interactive mode', async () => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    const fetch = vi.spyOn(client, 'fetch');
    client.nonInteractive = true;
    client.stdin.isTTY = false;
    client.setArgv(
      'project',
      'protection',
      'disable',
      'my-project',
      '--password',
      '--non-interactive'
    );
    expect(await project(client)).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      '/v9/projects/prj_123',
      expect.objectContaining({
        method: 'PATCH',
        body: { passwordProtection: null },
      })
    );
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      action: 'disable',
      passwordProtection: false,
    });
  });

  it('disables password protection when --password is set', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.scenario.patch('/v9/projects/prj_123', (req, res) => {
      expect(req.body).toEqual({ passwordProtection: null });
      res.json({ id: 'prj_123' });
    });

    client.setArgv(
      'project',
      'protection',
      'disable',
      'my-project',
      '--password'
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(0);
    await expect(client.stderr).toOutput('Deployment protection disabled');
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      'Password Protection is stopped for my-project. Its deployments no longer ask for a password.'
    );
    expect(stderr).toContain(
      'Any charge for Password Protection on this project ends with the current billing period.'
    );
    expect(stderr).toContain(
      'To buy it again, run `vercel project buy password-protection my-project`.'
    );
    expect(stderr).toContain(
      '`vercel project protection disable --password` is deprecated. Use `vercel project cancel password-protection`.'
    );
  });

  it('returns JSON for enable with --password on a project that already has it', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      passwordProtection: {
        deploymentType: 'prod_deployment_urls_and_all_previews',
      },
    } as typeof defaultProject);

    client.scenario.patch('/v9/projects/prj_123', (_req, res) => {
      res.json({ id: 'prj_123' });
    });

    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--password',
      '--format',
      'json'
    );
    const exitCode = await project(client);
    expect(exitCode).toBe(0);

    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out).toMatchObject({
      action: 'enable',
      projectId: 'prj_123',
      projectName: 'my-project',
      passwordProtection: true,
    });
  });

  it('changes the password of a project that already has it with --protection-password', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      passwordProtection: {
        deploymentType: 'prod_deployment_urls_and_all_previews',
      },
    } as typeof defaultProject);
    const typed = vi.spyOn(client.input, 'text');

    client.scenario.patch('/v9/projects/prj_123', (req, res) => {
      expect(req.body).toEqual({
        passwordProtection: {
          deploymentType: 'prod_deployment_urls_and_all_previews',
          password: 's3cret',
        },
      });
      res.json({ id: 'prj_123' });
    });

    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--password',
      '--protection-password',
      's3cret'
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(0);
    expect(typed).not.toHaveBeenCalled();
    await expect(client.stderr).toOutput('Deployment protection enabled');
    expect(client.stderr.getFullOutput()).toContain(
      '`vercel project protection enable --password` is deprecated. Use `vercel project buy password-protection`.'
    );
  });

  it('requires --password when --protection-password is set', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--protection-password',
      's3cret'
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput('requires `--password`');
  });

  it('rejects --protection-password with disable', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.setArgv(
      'project',
      'protection',
      'disable',
      'my-project',
      '--password',
      '--protection-password',
      's3cret'
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput('can only be used with');
  });

  it('rejects empty --protection-password', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--password',
      '--protection-password',
      '   '
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput('Invalid --protection-password');
  });

  it('rejects --protection-password longer than 72 characters', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--password',
      '--protection-password',
      'a'.repeat(73)
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput('Invalid --protection-password');
  });
});

describe('project protection (customer support code visibility)', () => {
  it('sets customerSupportCodeVisibility', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.scenario.patch('/v9/projects/prj_123', (req, res) => {
      expect(req.body).toEqual({ customerSupportCodeVisibility: true });
      res.json({ id: 'prj_123' });
    });

    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--customer-support-code-visibility',
      '--format',
      'json'
    );
    const exitCode = await project(client);
    expect(exitCode).toBe(0);

    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out).toMatchObject({
      action: 'enable',
      projectId: 'prj_123',
      projectName: 'my-project',
      customerSupportCodeVisibility: true,
    });
  });
});

describe('project protection (Vercel Passport)', () => {
  const projectWithPassport = {
    ...defaultProject,
    id: 'prj_123',
    name: 'my-project',
    ssoProtection: null,
    passport: { connectorId: 'scl_123', deploymentType: 'all' },
  };

  it('includes passport when listing project protection as JSON', async () => {
    useProject(projectWithPassport as any);

    client.setArgv('project', 'protection', 'my-project', '--format', 'json');
    const exitCode = await project(client);
    expect(exitCode).toBe(0);
    const payload = JSON.parse(client.stdout.getFullOutput().trim());
    expect(payload.ssoProtection).toBeNull();
    expect(payload.passport).toEqual({
      connectorId: 'scl_123',
      deploymentType: 'all',
    });
  });

  it('prints passport with the other protection settings', async () => {
    useProject(projectWithPassport as any);

    client.setArgv('project', 'protection', 'my-project');
    const exitCode = await project(client);
    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'passport: {"connectorId":"scl_123","deploymentType":"all"}'
    );
  });

  it('leaves passport out for a project that does not have the setting', async () => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });

    client.setArgv('project', 'protection', 'my-project', '--format', 'json');
    expect(await project(client)).toBe(0);
    const payload = JSON.parse(client.stdout.getFullOutput().trim());
    expect(payload).not.toHaveProperty('passport');
  });
});

describe('project protection (skew)', () => {
  it('includes skewProtectionMaxAge when listing project protection as JSON', async () => {
    const projectWithSkew = {
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      skewProtectionMaxAge: 2592000,
    };
    useProject(projectWithSkew as any);

    client.setArgv('project', 'protection', 'my-project', '--format', 'json');
    const exitCode = await project(client);
    expect(exitCode).toBe(0);
    const payload = JSON.parse(client.stdout.getFullOutput().trim());
    expect(payload.skewProtectionMaxAge).toBe(2592000);
  });

  it('enables skew protection via skewProtectionMaxAge', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.scenario.patch('/v9/projects/prj_123', (req, res) => {
      expect(req.body).toEqual({ skewProtectionMaxAge: 2592000 });
      res.json({ id: 'prj_123' });
    });

    client.setArgv('project', 'protection', 'enable', 'my-project', '--skew');
    const exitCode = await project(client);

    expect(exitCode).toBe(0);
  });

  it('enables skew protection with custom --skew-max-age (seconds)', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.scenario.patch('/v9/projects/prj_123', (req, res) => {
      expect(req.body).toEqual({ skewProtectionMaxAge: 604800 });
      res.json({ id: 'prj_123' });
    });

    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--skew',
      '--skew-max-age',
      '604800'
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(0);
  });

  it('rejects disable with --skew-max-age', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.setArgv(
      'project',
      'protection',
      'disable',
      'my-project',
      '--skew',
      '--skew-max-age',
      '604800'
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput('skew-max-age');
  });

  it('rejects invalid --skew-max-age', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--skew',
      '--skew-max-age',
      'not-a-number'
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput('Invalid --skew-max-age');
  });

  it('returns JSON for enable with --skew', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.scenario.patch('/v9/projects/prj_123', (_req, res) => {
      res.json({ id: 'prj_123' });
    });

    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--skew',
      '--format',
      'json'
    );
    const exitCode = await project(client);
    expect(exitCode).toBe(0);

    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out).toMatchObject({
      action: 'enable',
      projectId: 'prj_123',
      projectName: 'my-project',
      skewProtection: true,
      skewProtectionMaxAge: 2592000,
    });
  });
});

describe('project protection (git fork)', () => {
  it('sets gitForkProtection', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.scenario.patch('/v9/projects/prj_123', (req, res) => {
      expect(req.body).toEqual({ gitForkProtection: false });
      res.json({ id: 'prj_123' });
    });

    client.setArgv(
      'project',
      'protection',
      'disable',
      'my-project',
      '--git-fork-protection'
    );
    const exitCode = await project(client);

    expect(exitCode).toBe(0);
  });

  it('returns JSON for enable with --git-fork-protection', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.scenario.patch('/v9/projects/prj_123', (_req, res) => {
      res.json({ id: 'prj_123' });
    });

    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--git-fork-protection',
      '--format',
      'json'
    );
    const exitCode = await project(client);
    expect(exitCode).toBe(0);

    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out).toMatchObject({
      action: 'enable',
      projectId: 'prj_123',
      projectName: 'my-project',
      gitForkProtection: true,
    });
  });
});

describe('project protection (automation bypass)', () => {
  it('enables protection bypass via project bypass endpoint', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.scenario.patch(
      '/v1/projects/prj_123/protection-bypass',
      (req, res) => {
        expect(req.body).toEqual({
          generate: {},
        });
        res.json({ protectionBypass: {} });
      }
    );

    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--protection-bypass',
      '--format',
      'json'
    );
    const exitCode = await project(client);
    expect(exitCode).toBe(0);

    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out).toMatchObject({
      action: 'enable',
      projectId: 'prj_123',
      projectName: 'my-project',
      protectionBypass: true,
    });
  });

  it('reports bypass state in JSON without the secrets', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      protectionBypass: {
        'bypass-secret-alpha': {
          scope: 'automation-bypass',
          createdAt: 1,
          createdBy: 'user_123',
        },
        'bypass-secret-beta': {
          scope: 'automation-bypass',
          createdAt: 2,
          createdBy: 'user_123',
        },
      },
    });

    client.setArgv('project', 'protection', 'my-project', '--format', 'json');
    const exitCode = await project(client);
    expect(exitCode).toBe(0);

    const output = client.stdout.getFullOutput();
    expect(JSON.parse(output.trim())).toMatchObject({
      projectId: 'prj_123',
      name: 'my-project',
      protectionBypass: { enabled: true, count: 2 },
    });
    expect(output).not.toContain('bypass-secret');
    expect(client.stderr.getFullOutput()).not.toContain('bypass-secret');
  });

  it('prints bypass state to stderr without the secrets', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      protectionBypass: {
        'bypass-secret-alpha': {
          scope: 'automation-bypass',
          createdAt: 1,
          createdBy: 'user_123',
        },
      },
    });

    client.setArgv('project', 'protection', 'my-project');
    const exitCode = await project(client);
    expect(exitCode).toBe(0);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('{"enabled":true,"count":1}');
    expect(stderr).not.toContain('bypass-secret');
    expect(client.stdout.getFullOutput()).not.toContain('bypass-secret');
  });

  it('requires bypass secret when disabling protection bypass', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
    });

    client.setArgv(
      'project',
      'protection',
      'disable',
      'my-project',
      '--protection-bypass'
    );
    const exitCode = await project(client);
    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput('requires --protection-bypass-secret');
  });
});

describe('project protection --deployment-type and status', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    client.nonInteractive = false;
  });

  it('keeps the legacy default for bare `enable --vercel-authentication`', async () => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--vercel-authentication'
    );
    expect(await project(client)).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      '/v9/projects/prj_123',
      expect.objectContaining({
        method: 'PATCH',
        body: {
          ssoProtection: {
            deploymentType: 'prod_deployment_urls_and_all_previews',
          },
        },
      })
    );
    expect(client.stderr.getFullOutput()).not.toContain('changed from');
  });

  it.each([
    ['preview', 'preview'],
    ['standard', 'all_except_custom_domains'],
    ['all', 'all'],
    ['legacy-standard', 'prod_deployment_urls_and_all_previews'],
    ['all_except_custom_domains', 'all_except_custom_domains'],
  ])('maps --deployment-type %s to %s for --sso', async (flag, apiValue) => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--vercel-authentication',
      '--deployment-type',
      flag,
      '--json'
    );
    expect(await project(client)).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      '/v9/projects/prj_123',
      expect.objectContaining({
        method: 'PATCH',
        body: { ssoProtection: { deploymentType: apiValue } },
      })
    );
    const out = JSON.parse(client.stdout.getFullOutput());
    expect(out).toMatchObject({ action: 'enable', ssoProtection: true });
    expect(out.previousSsoDeploymentType).toBeUndefined();
  });

  it('applies --deployment-type to --password', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      passwordProtection: { deploymentType: 'all' },
    } as typeof defaultProject);
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--password',
      '--deployment-type',
      'preview'
    );
    expect(await project(client)).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      '/v9/projects/prj_123',
      expect.objectContaining({
        method: 'PATCH',
        body: { passwordProtection: { deploymentType: 'preview' } },
      })
    );
  });

  it('applies --deployment-type all when re-enabling Password Protection', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      passwordProtection: { deploymentType: 'preview' },
    } as typeof defaultProject);
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--password',
      '--deployment-type',
      'all',
      '--json'
    );
    expect(await project(client)).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      '/v9/projects/prj_123',
      expect.objectContaining({
        method: 'PATCH',
        body: { passwordProtection: { deploymentType: 'all' } },
      })
    );
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      passwordProtection: true,
      passwordDeploymentType: 'all',
      previousPasswordDeploymentType: 'preview',
    });
  });

  it.each([
    [['--password'], { passwordProtection: { deploymentType: 'all' } }],
    [['--skew'], { skewProtectionMaxAge: 2592000 }],
    [['--git-fork-protection'], { gitForkProtection: true }],
  ])('applies --vercel-authentication when combined with %j', async (extraFlags, extraBody) => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      passwordProtection: { deploymentType: 'all' },
    } as typeof defaultProject);
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--vercel-authentication',
      ...extraFlags,
      '--deployment-type',
      'all'
    );
    expect(await project(client)).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      '/v9/projects/prj_123',
      expect.objectContaining({
        method: 'PATCH',
        body: {
          ssoProtection: { deploymentType: 'all' },
          ...extraBody,
        },
      })
    );
  });

  it('rejects an unknown --deployment-type before any request', async () => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--vercel-authentication',
      '--deployment-type',
      'production'
    );
    expect(await project(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Expected one of: standard, all, preview, legacy-standard'
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [['disable', 'my-project', '--vercel-authentication']],
    [['enable', 'my-project', '--skew']],
    [['my-project']],
  ])('rejects --deployment-type outside enable --vercel-authentication|--password (%j)', async args => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'project',
      'protection',
      ...args,
      '--deployment-type',
      'preview'
    );
    expect(await project(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      '`--deployment-type` can only be used with `project protection enable`'
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('warns when `--deployment-type` replaces a different existing setting', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      ssoProtection: { deploymentType: 'all' },
    } as typeof defaultProject);
    client.scenario.patch('/v9/projects/prj_123', (req, res) => {
      expect(req.body).toEqual({
        ssoProtection: {
          deploymentType: 'all_except_custom_domains',
        },
      });
      res.json({ id: 'prj_123' });
    });
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--vercel-authentication',
      '--deployment-type',
      'standard'
    );
    expect(await project(client)).toBe(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      'Vercel Authentication changed from All Deployments to Standard Protection'
    );
    expect(stderr).toContain('--deployment-type all');
    expect(stderr).toContain(
      'Deployment protection enabled for my-project (Standard Protection)'
    );
  });

  it('reports the previous setting in JSON without warnings on stderr', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      ssoProtection: { deploymentType: 'all' },
    } as typeof defaultProject);
    client.scenario.patch('/v9/projects/prj_123', (_req, res) => {
      res.json({ id: 'prj_123' });
    });
    client.setArgv(
      'project',
      'protection',
      'enable',
      'my-project',
      '--vercel-authentication',
      '--deployment-type',
      'standard',
      '--json'
    );
    expect(await project(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      ssoProtection: true,
      ssoDeploymentType: 'standard',
      previousSsoDeploymentType: 'all',
    });
    expect(client.stderr.getFullOutput()).not.toContain('changed from');
  });

  it('`status` shows readable coverage', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      ssoProtection: { deploymentType: 'preview' },
      passwordProtection: null,
    } as typeof defaultProject);
    client.setArgv('project', 'protection', 'status', 'my-project');
    expect(await project(client)).toBe(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('Protection settings');
    expect(stderr).toContain(
      'Vercel Authentication: Pre-Production Deployments (legacy) (--deployment-type preview)'
    );
    expect(stderr).toContain('Password Protection: Off');
    expect(stderr).not.toContain('ssoProtection:');
  });

  it('`status --json` keeps raw fields and adds deploymentTypes', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      ssoProtection: { deploymentType: 'all_except_custom_domains' },
    } as typeof defaultProject);
    client.setArgv('project', 'protection', 'status', 'my-project', '--json');
    expect(await project(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      projectId: 'prj_123',
      ssoProtection: { deploymentType: 'all_except_custom_domains' },
      deploymentTypes: {
        ssoProtection: 'standard',
        passwordProtection: 'off',
      },
    });
  });

  it('bare `protection` still shows status', async () => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    client.setArgv('project', 'protection', 'my-project', '--json');
    expect(await project(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      projectId: 'prj_123',
      deploymentTypes: { ssoProtection: 'off' },
    });
  });

  it('rejects extra arguments to `status`', async () => {
    client.setArgv('project', 'protection', 'status', 'a', 'b');
    expect(await project(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Usage: `vercel project protection status [name]`'
    );
  });
});

describe('project protection status never prints bypass secrets', () => {
  const SECRET = 'bypass-secret-abcdefghijklmnopqrstuvwxyz';

  function useProjectWithBypass() {
    useProject({
      ...defaultProject,
      id: 'prj_123',
      name: 'my-project',
      protectionBypass: {
        [SECRET]: {
          createdAt: 1700000000000,
          createdBy: 'user_123',
          scope: 'automation-bypass',
        },
      },
    } as typeof defaultProject);
  }

  it('omits secrets from JSON and keeps non-secret metadata', async () => {
    useProjectWithBypass();
    client.setArgv('project', 'protection', 'status', 'my-project', '--json');
    expect(await project(client)).toBe(0);
    const stdout = client.stdout.getFullOutput();
    expect(stdout).not.toContain(SECRET);
    const out = JSON.parse(stdout);
    expect(out).not.toHaveProperty('protectionBypass');
    expect(out.protectionBypassSecrets).toEqual([
      {
        scope: 'automation-bypass',
        createdAt: 1700000000000,
        createdBy: 'user_123',
      },
    ]);
  });

  it('summarizes bypass secrets in human output without the secret', async () => {
    useProjectWithBypass();
    client.setArgv('project', 'protection', 'status', 'my-project');
    expect(await project(client)).toBe(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('Protection bypass: 1 secret (automation-bypass)');
    expect(stderr).not.toContain(SECRET);
    expect(client.stdout.getFullOutput()).not.toContain(SECRET);
  });
});

describe('project protection deprecated option names', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    client.nonInteractive = false;
  });

  it('accepts --sso as a deprecated alias and warns', async () => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv('project', 'protection', 'enable', 'my-project', '--sso');
    expect(await project(client)).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      '/v9/projects/prj_123',
      expect.objectContaining({
        method: 'PATCH',
        body: {
          ssoProtection: {
            deploymentType: 'prod_deployment_urls_and_all_previews',
          },
        },
      })
    );
    expect(client.stderr.getFullOutput()).toContain(
      '--sso is deprecated. Use --vercel-authentication.'
    );
  });

  it('reports the --sso deprecation warning in JSON', async () => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'project',
      'protection',
      'disable',
      'my-project',
      '--sso',
      '--json'
    );
    expect(await project(client)).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      '/v9/projects/prj_123',
      expect.objectContaining({
        method: 'PATCH',
        body: { ssoProtection: null },
      })
    );
    const out = JSON.parse(client.stdout.getFullOutput());
    expect(out).toMatchObject({ action: 'disable', ssoProtection: false });
    expect(out.warnings).toEqual([
      {
        reason: 'deprecated',
        message: '--sso is deprecated. Use --vercel-authentication.',
      },
    ]);
    expect(client.stderr.getFullOutput()).not.toContain('deprecated');
  });

  it('does not add warnings to JSON when only new names are used', async () => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    vi.spyOn(client, 'fetch');
    client.setArgv(
      'project',
      'protection',
      'disable',
      'my-project',
      '--vercel-authentication',
      '--json'
    );
    expect(await project(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).not.toHaveProperty(
      'warnings'
    );
  });

  it.each([
    ['--sso', '--vercel-authentication'],
  ])('rejects %s together with %s', async (oldName, newName) => {
    useProject({ ...defaultProject, id: 'prj_123', name: 'my-project' });
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'project',
      'protection',
      'disable',
      'my-project',
      oldName,
      newName
    );
    expect(await project(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      `Can't use ${newName} with ${oldName}.`
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('project protection enable and disable in an unlinked directory', () => {
  // The directory has the same name as a project of the team, so the link
  // flow would find that project.
  function setup() {
    const cwd = setupTmpDir('acme-web');
    useUser({ version: 'northstar' });
    const [team] = useTeams('team_dummy') as Team[];
    useProject({ ...defaultProject, id: 'prj_acme', name: 'acme-web' });
    const fetch = vi.spyOn(client, 'fetch');
    client.cwd = cwd;
    return { cwd, team, fetch };
  }

  function patches(fetch: { mock: { calls: unknown[][] } }) {
    return fetch.mock.calls.filter(
      ([, init]) =>
        (init as { method?: string } | undefined)?.method === 'PATCH'
    );
  }

  function mockExit() {
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as () => never);
  }

  function runWithoutTerminal({ agent = true } = {}) {
    client.stdin.isTTY = false;
    client.isAgent = agent;
    client.nonInteractive = agent;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    client.isAgent = false;
    client.nonInteractive = false;
    client.stdin.isTTY = true;
  });

  it.each([
    { run: 'an agent with no terminal', agent: true, args: [] },
    { run: '--non-interactive', agent: false, args: ['--non-interactive'] },
  ])('$run: stops with not_linked for disable, before any link or change', async ({
    agent,
    args,
  }) => {
    const { cwd, fetch } = setup();
    mockExit();
    client.stdin.isTTY = false;
    client.isAgent = agent;
    client.nonInteractive = true;
    client.setArgv(
      'project',
      'protection',
      'disable',
      '--vercel-authentication',
      ...args
    );

    await expect(project(client)).rejects.toThrow('exit:2');

    const suffix = args.map(a => ` ${a}`).join('');
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      status: 'action_required',
      reason: 'not_linked',
      message:
        "Can't disable protection without a project in non-interactive mode. This directory isn't linked.",
      next: [
        {
          command: `vercel project protection disable <PROJECT> --vercel-authentication${suffix}`,
          argv: [
            'vercel',
            'project',
            'protection',
            'disable',
            '<PROJECT>',
            '--vercel-authentication',
            ...args,
          ],
          when: 'Replace <PROJECT> with the project name or ID',
        },
        {
          command: `vercel link${suffix}`,
          argv: ['vercel', 'link', ...args],
          when: 'Link this directory to a project first',
        },
      ],
      hint: 'Run one of the commands in next[] to complete without prompting.',
    });
    expect(existsSync(join(cwd, '.vercel'))).toBe(false);
    expect(patches(fetch)).toEqual([]);
    expect(client.stderr.getFullOutput()).not.toContain('Linked');
  });

  it('stops with not_linked for enable', async () => {
    const { cwd, fetch } = setup();
    mockExit();
    runWithoutTerminal();
    client.setArgv(
      'project',
      'protection',
      'enable',
      '--skew',
      '--skew-max-age',
      '604800'
    );

    await expect(project(client)).rejects.toThrow('exit:2');

    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'not_linked',
      message:
        "Can't enable protection without a project in non-interactive mode. This directory isn't linked.",
    });
    expect(payload.next[0]).toEqual({
      command:
        'vercel project protection enable <PROJECT> --skew --skew-max-age 604800',
      argv: [
        'vercel',
        'project',
        'protection',
        'enable',
        '<PROJECT>',
        '--skew',
        '--skew-max-age',
        '604800',
      ],
      when: 'Replace <PROJECT> with the project name or ID',
    });
    expect(existsSync(join(cwd, '.vercel'))).toBe(false);
    expect(patches(fetch)).toEqual([]);
  });

  it('prints the error for a run with no terminal that is not an agent', async () => {
    const { cwd, fetch } = setup();
    runWithoutTerminal({ agent: false });
    client.setArgv(
      'project',
      'protection',
      'disable',
      '--vercel-authentication'
    );

    expect(await project(client)).toBe(2);

    expect(client.stderr.getFullOutput()).toBe(
      [
        `${chars.fatal} Can't disable protection without a project in non-interactive mode. This directory isn't linked.`,
        '',
        '  Name the project:',
        '    vercel project protection disable <PROJECT> --vercel-authentication',
        '  Or link this directory to a project:',
        '    vercel link',
        '',
      ].join('\n')
    );
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).not.toContain(
      'requires confirmation'
    );
    expect(existsSync(join(cwd, '.vercel'))).toBe(false);
    expect(patches(fetch)).toEqual([]);
  });

  it('keeps the options and global options, never a secret, and leaves out --yes', async () => {
    setup();
    mockExit();
    runWithoutTerminal();
    client.setArgv(
      'project',
      'protection',
      'disable',
      '--sso',
      '--protection-bypass',
      '--protection-bypass-secret',
      's3cr3t-value',
      '--yes',
      '--scope',
      'acme',
      '--token',
      'tok_secret'
    );

    await expect(project(client)).rejects.toThrow('exit:2');

    const out = client.stdout.getFullOutput();
    expect(out).not.toContain('s3cr3t-value');
    expect(out).not.toContain('tok_secret');
    expect(JSON.parse(out).next).toEqual([
      {
        command:
          'vercel project protection disable <PROJECT> --vercel-authentication --protection-bypass --protection-bypass-secret <SECRET> --scope acme',
        argv: [
          'vercel',
          'project',
          'protection',
          'disable',
          '<PROJECT>',
          '--vercel-authentication',
          '--protection-bypass',
          '--protection-bypass-secret',
          '<SECRET>',
          '--scope',
          'acme',
        ],
        when: 'Replace <PROJECT> with the project name or ID, and fill in <SECRET>',
      },
      {
        command: 'vercel link --scope acme',
        argv: ['vercel', 'link', '--scope', 'acme'],
        when: 'Link this directory to a project first',
      },
    ]);
  });

  function runInDirectory(name: string) {
    const { cwd } = setup();
    const dir = join(cwd, name);
    mkdirSync(dir);
    client.cwd = dir;
    mockExit();
    runWithoutTerminal();
    client.setArgv('project', 'protection', 'disable', '--skew', '--cwd', dir);
    return dir;
  }

  it.skipIf(process.platform === 'win32')(
    'quotes --cwd for the shell',
    async () => {
      const dir = runInDirectory("it's $here");

      await expect(project(client)).rejects.toThrow('exit:2');
      expect(JSON.parse(client.stdout.getFullOutput()).next[1]).toEqual({
        command: `vercel link --cwd '${dir.replace(/'/g, `'\\''`)}'`,
        argv: ['vercel', 'link', '--cwd', dir],
        when: 'Link this directory to a project first',
      });
    }
  );

  it('prints <VALUE> on Windows for a --cwd that cmd and PowerShell would expand', async () => {
    const dir = runInDirectory('cost $here');
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      await expect(project(client)).rejects.toThrow('exit:2');
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
    }

    expect(JSON.parse(client.stdout.getFullOutput()).next).toEqual([
      {
        command:
          'vercel project protection disable <PROJECT> --skew --cwd <VALUE>',
        argv: [
          'vercel',
          'project',
          'protection',
          'disable',
          '<PROJECT>',
          '--skew',
          '--cwd',
          dir,
        ],
        when: 'Replace <PROJECT> with the project name or ID, and fill in <VALUE>',
      },
      {
        command: 'vercel link --cwd <VALUE>',
        argv: ['vercel', 'link', '--cwd', dir],
        when: 'Link this directory to a project first, and fill in <VALUE>',
      },
    ]);
  });

  it('changes the project named in the arguments', async () => {
    const { cwd, fetch } = setup();
    runWithoutTerminal();
    client.setArgv(
      'project',
      'protection',
      'disable',
      'acme-web',
      '--vercel-authentication'
    );

    expect(await project(client)).toBe(0);
    expect(patches(fetch)).toEqual([
      [
        '/v9/projects/prj_acme',
        expect.objectContaining({ body: { ssoProtection: null } }),
      ],
    ]);
    expect(existsSync(join(cwd, '.vercel'))).toBe(false);
  });

  it('changes the linked project', async () => {
    const { cwd, team, fetch } = setup();
    mkdirSync(join(cwd, '.vercel'));
    writeFileSync(
      join(cwd, '.vercel', 'project.json'),
      JSON.stringify({ orgId: team.id, projectId: 'prj_acme' })
    );
    runWithoutTerminal();
    client.setArgv(
      'project',
      'protection',
      'disable',
      '--vercel-authentication'
    );

    expect(await project(client)).toBe(0);
    expect(patches(fetch)).toEqual([
      ['/v9/projects/prj_acme', expect.objectContaining({ method: 'PATCH' })],
    ]);
  });

  it('changes the project of VERCEL_ORG_ID and VERCEL_PROJECT_ID', async () => {
    const { cwd, team, fetch } = setup();
    vi.stubEnv('VERCEL_ORG_ID', team.id);
    vi.stubEnv('VERCEL_PROJECT_ID', 'prj_acme');
    runWithoutTerminal();
    client.setArgv(
      'project',
      'protection',
      'disable',
      '--vercel-authentication'
    );

    expect(await project(client)).toBe(0);
    expect(patches(fetch)).toEqual([
      ['/v9/projects/prj_acme', expect.objectContaining({ method: 'PATCH' })],
    ]);
    expect(existsSync(join(cwd, '.vercel'))).toBe(false);
  });

  it('still asks a person at a terminal which project to link', async () => {
    const { cwd, fetch } = setup();
    client.stdin.isTTY = true;
    client.setArgv(
      'project',
      'protection',
      'disable',
      '--vercel-authentication'
    );

    const exitCode = project(client);
    await expect(client.stderr).toOutput('Which project?');
    expect(client.stderr.getFullOutput()).toContain('acme-web (folder name)');
    client.stdin.write('\n');
    await expect(client.stderr).toOutput(
      'Pull development environment variables'
    );
    client.stdin.write('n\n');

    expect(await exitCode).toBe(0);
    expect(existsSync(join(cwd, '.vercel', 'project.json'))).toBe(true);
    expect(patches(fetch)).toEqual([
      ['/v9/projects/prj_acme', expect.objectContaining({ method: 'PATCH' })],
    ]);
    expect(client.stderr.getFullOutput()).not.toContain("isn't linked");
  });
});
