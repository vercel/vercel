import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { createCiGitRepo } from '../../../mocks/ci';
import ci from '../../../../src/commands/ci';
import { runWithJsonOutput } from '../../../../src/util/json-output';

const SETTINGS_PATH = '/v1/vercel-ci/repository-settings';

const REPO = {
  provider: 'github',
  organizationId: 'vercel',
  repository: 'next.js',
};

type SettingsError = {
  status: number;
  code: string;
  message?: string;
  action?: string;
  link?: string;
};

function useSettings(options: {
  enabled: boolean;
  patchError?: SettingsError;
}) {
  const calls = {
    getQuery: undefined as Record<string, unknown> | undefined,
    patches: [] as Array<{ query: Record<string, unknown>; body: unknown }>,
  };
  client.scenario.get(SETTINGS_PATH, (req, res) => {
    calls.getQuery = req.query;
    res.json(
      options.enabled
        ? { ...REPO, ciEnabled: true, ciEnabledAt: 1, updatedAt: 1 }
        : { ...REPO, ciEnabled: false }
    );
  });
  client.scenario.patch(SETTINGS_PATH, (req, res) => {
    calls.patches.push({ query: req.query, body: req.body });
    if (options.patchError) {
      res.setHeader('retry-after', '0');
      const { status, ...details } = options.patchError;
      res.status(status).json({
        error: { message: 'Remote message.', ...details },
      });
      return;
    }
    res.json({
      ...REPO,
      ciEnabled: !options.enabled,
      ciEnabledAt: 2,
      updatedAt: 2,
    });
  });
  return calls;
}

function useSettingsError(
  status: number,
  code: string,
  details: Omit<SettingsError, 'status' | 'code'> = {}
) {
  client.scenario.get(SETTINGS_PATH, (_req, res) => {
    res.setHeader('retry-after', '0');
    res.status(status).json({
      error: { code, message: 'Remote message.', ...details },
    });
  });
}

describe.each(['enable', 'disable'] as const)('ci %s', action => {
  const enabled = action === 'enable';
  const outcome = enabled ? 'enabled' : 'disabled';
  const receipt = enabled ? 'Enabled' : 'Disabled';
  const next = enabled
    ? [
        {
          command: 'vercel ci list',
          when: 'List Vercel CI runs after you push a commit',
        },
      ]
    : [];

  function useCurrentSettings(alreadySet = false) {
    return useSettings({ enabled: alreadySet ? enabled : !enabled });
  }

  beforeEach(() => {
    vi.stubEnv('CI', '');
    useUser();
    client.cwd = createCiGitRepo().cwd;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function addUpstream() {
    execFileSync(
      'git',
      ['remote', 'add', 'upstream', 'https://github.com/acme/app.git'],
      { cwd: client.cwd }
    );
  }

  it.each([
    true,
    false,
  ])('selects a remote interactively with stdout TTY=%s', async stdoutIsTTY => {
    client.stdout.isTTY = stdoutIsTTY;
    addUpstream();
    const calls = useCurrentSettings();
    client.setArgv('ci', action);
    const result = ci(client);

    await expect(client.stderr).toOutput('Which Git remote should be used?');
    expect(calls.getQuery).toBeUndefined();
    expect(calls.patches).toHaveLength(0);
    client.stdin.write('\u001b[B\r');

    expect(await result).toBe(0);
    const selectedRepo = {
      ...REPO,
      organizationId: 'acme',
      repository: 'app',
    };
    expect(calls.getQuery).toMatchObject(selectedRepo);
    expect(calls.patches[0].query).toMatchObject(selectedRepo);
    expect(client.stderr.getFullOutput()).toContain('acme/app');
    expect(client.stderr.getFullOutput()).not.toContain('vercel ci list');
  });

  it('uses the only remote even when it is not origin', async () => {
    execFileSync('git', ['remote', 'rename', 'origin', 'upstream'], {
      cwd: client.cwd,
    });
    const select = vi.spyOn(client.input, 'select');
    const calls = useCurrentSettings();
    client.nonInteractive = true;
    client.setArgv('ci', action);

    expect(await ci(client)).toBe(0);
    expect(calls.getQuery).toMatchObject(REPO);
    expect(select).not.toHaveBeenCalled();
  });

  it.each([
    ['--remote', 'upstream'],
    ['--remote=upstream'],
    ['--remote', 'upstream', '--json'],
  ])('uses an explicit remote without prompting: %j', async (...flags) => {
    addUpstream();
    const select = vi.spyOn(client.input, 'select');
    const calls = useCurrentSettings();
    client.nonInteractive = true;
    client.setArgv('ci', action, ...flags);

    expect(await ci(client)).toBe(0);
    const selectedRepo = { ...REPO, organizationId: 'acme', repository: 'app' };
    expect(calls.getQuery).toMatchObject(selectedRepo);
    expect(calls.patches[0].query).toMatchObject(selectedRepo);
    expect(select).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toBe('');
    expect(JSON.parse(client.stdout.getFullOutput()).next).toEqual([]);
  });

  it.each([
    'non-interactive',
    'json',
    'format-json',
  ])('requires --remote with multiple remotes in %s mode', async mode => {
    addUpstream();
    const select = vi.spyOn(client.input, 'select');
    const calls = useCurrentSettings();
    client.nonInteractive = mode === 'non-interactive';
    client.setArgv(
      'ci',
      action,
      ...(mode === 'json'
        ? ['--json']
        : mode === 'format-json'
          ? ['--format', 'json']
          : [])
    );

    expect(await ci(client)).toBe(2);
    expect(calls.getQuery).toBeUndefined();
    expect(calls.patches).toHaveLength(0);
    expect(select).not.toHaveBeenCalled();
    const error =
      client.stdout.getFullOutput() || client.stderr.getFullOutput();
    expect(error).toContain('multiple Git remotes');
    expect(error).toContain('--remote <NAME>');
  });

  it.each([
    'dotted-name',
    'included-config',
    'worktree',
  ])('discovers effective Git remotes: %s', async mode => {
    let remote = 'upstream';
    if (mode === 'dotted-name') {
      remote = 'upstream.dev';
      execFileSync(
        'git',
        ['remote', 'add', remote, 'https://github.com/acme/app.git'],
        { cwd: client.cwd }
      );
    } else if (mode === 'included-config') {
      const configPath = join(client.cwd, 'extra-git-config');
      writeFileSync(
        configPath,
        '[remote "upstream"]\nurl = https://github.com/acme/app.git\n'
      );
      execFileSync('git', ['config', 'include.path', configPath], {
        cwd: client.cwd,
      });
    } else {
      addUpstream();
      const worktree = join(client.cwd, 'worktree');
      execFileSync('git', ['worktree', 'add', '--detach', worktree], {
        cwd: client.cwd,
        stdio: 'pipe',
      });
      client.cwd = worktree;
    }
    const calls = useCurrentSettings();
    client.nonInteractive = true;
    client.setArgv('ci', action, '--remote', remote);

    expect(await ci(client)).toBe(0);
    expect(calls.getQuery).toMatchObject({
      organizationId: 'acme',
      repository: 'app',
    });
  });

  it.each([
    'piped-stdin',
    'redirected-stderr',
    'ci',
    'agent',
  ])('does not prompt in %s mode', async mode => {
    addUpstream();
    const select = vi.spyOn(client.input, 'select');
    const calls = useCurrentSettings();
    if (mode === 'piped-stdin') client.stdin.isTTY = false;
    if (mode === 'redirected-stderr') client.stderr.isTTY = false;
    if (mode === 'ci') vi.stubEnv('CI', '1');
    if (mode === 'agent') {
      client.isAgent = true;
      client.nonInteractive = true;
    }
    client.setArgv('ci', action);

    expect(await ci(client)).toBe(2);
    expect(select).not.toHaveBeenCalled();
    expect(calls.getQuery).toBeUndefined();
    expect(calls.patches).toHaveLength(0);
    const error =
      client.stdout.getFullOutput() || client.stderr.getFullOutput();
    expect(error).toContain('--remote <NAME>');
  });

  it.each([
    'missing',
    '',
    'https://github.com/acme/app.git',
  ])('rejects an invalid remote %j without falling back to origin', async remote => {
    const select = vi.spyOn(client.input, 'select');
    const calls = useCurrentSettings();
    client.nonInteractive = true;
    client.setArgv('ci', action, `--remote=${remote}`);

    expect(await ci(client)).toBe(2);
    expect(calls.getQuery).toBeUndefined();
    expect(calls.patches).toHaveLength(0);
    expect(select).not.toHaveBeenCalled();
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message: expect.stringContaining(
        '--remote must name an existing Git remote'
      ),
    });
  });

  it('rejects an unsupported selected remote rather than using origin', async () => {
    execFileSync(
      'git',
      ['remote', 'add', 'upstream', 'https://gitlab.com/acme/app.git'],
      { cwd: client.cwd }
    );
    const calls = useCurrentSettings();
    client.nonInteractive = true;
    client.setArgv('ci', action, '--remote', 'upstream');

    expect(await ci(client)).toBe(1);
    expect(calls.getQuery).toBeUndefined();
    expect(calls.patches).toHaveLength(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      reason: 'git_repository_required',
    });
  });

  it('documents the remote selector in help without API requests', async () => {
    const calls = useCurrentSettings();
    client.setArgv('ci', action, '--help');

    expect(await ci(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('--remote');
    expect(client.stderr.getFullOutput()).toContain('--remote upstream');
    expect(calls.getQuery).toBeUndefined();
    expect(calls.patches).toHaveLength(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'flag:help', value: `ci:${action}` },
    ]);
  });

  it('updates Vercel CI for the origin repository', async () => {
    const calls = useCurrentSettings();
    client.setArgv('ci', action);

    expect(await ci(client)).toBe(0);
    expect(calls.getQuery).toMatchObject(REPO);
    expect(calls.patches).toEqual([
      { query: expect.objectContaining(REPO), body: { ciEnabled: enabled } },
    ]);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(receipt);
    expect(stderr).toContain('Vercel CI');
    expect(stderr).toContain('vercel/next.js');
    if (enabled) {
      expect(stderr).toContain('vercel ci list');
    } else {
      expect(stderr).not.toContain('vercel ci list');
    }
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('uses the current team for both settings requests', async () => {
    client.config.currentTeam = 'team_current';
    const calls = useCurrentSettings();
    client.nonInteractive = true;
    client.setArgv('ci', action);

    expect(await ci(client)).toBe(0);
    expect(calls.getQuery).toMatchObject({ ...REPO, teamId: 'team_current' });
    expect(calls.patches).toEqual([
      {
        query: expect.objectContaining({ ...REPO, teamId: 'team_current' }),
        body: { ciEnabled: enabled },
      },
    ]);
  });

  it('updates Vercel CI for an Entire repository by display owner and repository', async () => {
    client.cwd = createCiGitRepo({
      remote: 'entire://aws-us-east-2.entire.io/et/vercel/cody-vercel',
    }).cwd;
    const entireRepo = {
      provider: 'entire',
      organizationId: 'vercel',
      repository: 'cody-vercel',
    };
    const calls = useCurrentSettings();
    client.nonInteractive = true;
    client.setArgv('ci', action);

    expect(await ci(client)).toBe(0);
    expect(calls.getQuery).toMatchObject(entireRepo);
    expect(calls.patches).toEqual([
      {
        query: expect.objectContaining(entireRepo),
        body: { ciEnabled: enabled },
      },
    ]);
  });

  it('reports a no-op without updating when CI is already in the requested state', async () => {
    const calls = useCurrentSettings(true);
    client.setArgv('ci', action);

    expect(await ci(client)).toBe(0);
    expect(calls.patches).toHaveLength(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      `Vercel CI is already ${outcome} for vercel/next.js.`
    );
    expect(stderr).not.toContain('✓');
    if (!enabled) expect(stderr).not.toContain('vercel ci list');
  });

  it.each([
    ['--json'],
    ['--format', 'json'],
  ])('prints the result as JSON with %j', async (...flags) => {
    const calls = useCurrentSettings();
    client.setArgv('ci', action, ...flags);

    expect(await ci(client)).toBe(0);
    expect(calls.patches).toEqual([
      { query: expect.objectContaining(REPO), body: { ciEnabled: enabled } },
    ]);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      repository: {
        ...REPO,
        ciEnabled: enabled,
        ciEnabledAt: 2,
        updatedAt: 2,
      },
      outcome,
      next,
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('reports the changed result in non-interactive mode', async () => {
    useCurrentSettings();
    client.nonInteractive = true;
    client.setArgv('ci', action);

    expect(await ci(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      status: 'ok',
      repository: { ...REPO, ciEnabled: enabled, ciEnabledAt: 2, updatedAt: 2 },
      outcome,
      next,
      message: `${receipt} Vercel CI for vercel/next.js.`,
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    false,
    true,
  ])('reports unchanged as JSON with nonInteractive=%s', async nonInteractive => {
    const calls = useCurrentSettings(true);
    client.nonInteractive = nonInteractive;
    client.setArgv('ci', action, ...(nonInteractive ? [] : ['--json']));

    expect(await ci(client)).toBe(0);
    expect(calls.getQuery).toMatchObject(REPO);
    expect(calls.patches).toHaveLength(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      ...(nonInteractive
        ? {
            status: 'ok',
            message: `Vercel CI is already ${outcome} for vercel/next.js.`,
          }
        : {}),
      repository: enabled
        ? { ...REPO, ciEnabled: true, ciEnabledAt: 1, updatedAt: 1 }
        : { ...REPO, ciEnabled: false },
      outcome: 'unchanged',
      next,
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  describe.each(['GET', 'PATCH'] as const)('%s failures', method => {
    function useFailure(error: SettingsError) {
      if (method === 'GET') {
        const { status, code, ...details } = error;
        useSettingsError(status, code, details);
      } else {
        useSettings({ enabled: !enabled, patchError: error });
      }
    }

    describe.each([
      'terminal',
      'non-interactive',
      'json',
      'format-json',
    ])('%s configuration errors', mode => {
      it.each([
        {
          name: 'missing GitHub App',
          code: 'bad_request',
          apiAction: 'Install GitHub App',
          link: 'https://github.com/apps/vercel',
          message: 'Install the GitHub integration first.',
          hint: 'Install or configure the Vercel GitHub App with access to this repository.',
        },
        {
          name: 'missing limited GitHub App',
          code: 'bad_request',
          apiAction: 'Install GitHub App',
          link: 'https://github.com/apps/vercel-limited',
          message: 'Install the GitHub integration first.',
          hint: 'Install or configure the Vercel GitHub App with access to this repository.',
        },
        {
          name: 'repository not selected in the app',
          code: 'repo_not_found',
          apiAction: 'Open GitHub App Settings',
          link: 'https://github.com/organizations/vercel/settings/installations/123',
          message: 'The GitHub Integration needs access to this repository.',
          hint: 'Configure the Vercel GitHub App to allow access to this repository.',
        },
        {
          name: 'missing GitHub login connection',
          code: 'bad_request',
          apiAction: 'Add a Login Connection',
          link: 'https://vercel.com/docs/accounts/create-an-account#login-methods-and-connections',
          message: 'Add a Login Connection to your GitHub account first.',
          hint: 'Connect your GitHub account to your Vercel account.',
        },
        {
          name: 'insufficient repository permissions',
          code: 'repo_no_access',
          message: 'You need admin or write access to the repository.',
          hint: 'Ask a repository admin to grant your GitHub user write or admin access.',
        },
        {
          name: 'repository not found without an app action',
          code: 'repo_not_found',
          message: 'Check the repository name and access.',
          hint: 'Check the repository name and your GitHub access to it.',
        },
        {
          name: 'unrecognized API action',
          code: 'bad_request',
          apiAction: 'Reconnect GitHub',
          message: 'The GitHub connection needs attention.',
          hint: 'Review the API detail and resolve the repository configuration before trying again.',
        },
        {
          name: 'unknown bad request',
          code: 'bad_request',
          message: 'A different repository prerequisite is missing.',
          hint: 'Review the API detail and resolve the repository configuration before trying again.',
        },
      ])('explains $name without an unconditional retry', async ({
        code,
        apiAction,
        link,
        message,
        hint,
      }) => {
        useFailure({ status: 400, code, message, action: apiAction, link });
        client.nonInteractive = mode === 'non-interactive';
        client.setArgv(
          'ci',
          action,
          ...(mode === 'json'
            ? ['--json']
            : mode === 'format-json'
              ? ['--format', 'json']
              : [])
        );
        const json = mode === 'json' || mode === 'format-json';
        const result = json
          ? await runWithJsonOutput(client, () => ci(client))
          : await ci(client);
        expect(result).toBe(1);

        const stdout = client.stdout.getFullOutput();
        const stderr = client.stderr.getFullOutput();
        const headline = `Can't ${action} Vercel CI for vercel/next.js.`;
        const command = `vercel ci ${action} --remote origin`;
        if (mode === 'terminal') {
          expect(stdout).toBe('');
          expect(stderr).toContain(headline);
          expect(stderr).toContain(`API: ${message}`);
          expect(stderr).toContain(hint);
          expect(stderr).toContain(command);
          if (link) expect(stderr).toContain(link);
          if (apiAction) expect(stderr).toContain(`API action: ${apiAction}`);
          expect(stderr.indexOf(headline)).toBeLessThan(
            stderr.indexOf(message)
          );
        } else {
          const payload = JSON.parse(json ? stderr : stdout);
          expect(json ? stdout : stderr).toBe('');
          expect(payload).toMatchObject({
            status: 'error',
            reason: 'api_error',
            message: headline,
            hint,
            retryable: false,
            data: { httpStatus: 400, code, remoteMessage: message },
            next: [
              {
                command,
                when: 'After resolving the repository configuration, run',
              },
            ],
          });
          expect(payload.message).not.toContain(message);
          expect(payload.data.action).toBe(apiAction);
          expect(payload.verification_uri).toBe(link);
          if (
            (apiAction && apiAction !== 'Reconnect GitHub') ||
            code === 'repo_no_access'
          ) {
            expect(payload.userActionRequired).toBe(true);
          } else {
            expect(payload.userActionRequired).toBeUndefined();
          }
          expect(payload.outcome).toBeUndefined();
          expect(`${stdout}${stderr}`).not.toContain('\u001b');
        }
        const output = `${stdout}${stderr}`;
        expect(output).not.toContain('safe to repeat');
        expect(output).not.toContain('(HTTP 400)');
        expect(output).not.toContain('✓');
        if (!apiAction) expect(output).not.toContain('Install or configure');
      });
    });

    it.each([
      [403, 'forbidden', 'permission_denied'],
      [404, 'not_found', 'not_found'],
      [409, 'repository_linked_to_multiple_teams', 'conflict'],
      [429, 'rate_limited', 'rate_limited'],
      [500, 'internal_error', 'api_error'],
    ])('maps a %s response to %s', async (status, code, reason) => {
      if (method === 'GET') {
        useSettingsError(status, code);
      } else {
        useSettings({ enabled: !enabled, patchError: { status, code } });
      }
      client.nonInteractive = true;
      client.setArgv('ci', action);

      expect(await ci(client)).toBe(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({ status: 'error', reason });
      expect(payload.message).not.toContain('Remote message.');
      expect(payload.outcome).toBeUndefined();
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it.each([
      'javascript:alert(1)',
      'https://github.com.evil.example/apps/vercel',
      'https://user:secret@github.com/apps/vercel',
      'https://github.com/apps/vercel?token=secret',
      'https://github.com/apps/vercel\u001b[2J',
      'not a URL',
    ])('omits unsafe recovery link %j', async link => {
      useFailure({
        status: 400,
        code: 'bad_request',
        action: 'Install GitHub App',
        link,
      });
      client.nonInteractive = true;
      client.setArgv('ci', action);

      expect(await ci(client)).toBe(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.verification_uri).toBeUndefined();
      expect(payload.hint).toContain('Install or configure');
      expect(JSON.stringify(payload)).not.toContain(link);
    });

    it.each([
      false,
      true,
    ])('keeps sanitized API text separate (non-interactive: %s)', async nonInteractive => {
      useFailure({
        status: 400,
        code: 'new_configuration_error',
        message: '\u001b[31mRemote\u001b[0m\nmessage\u0007\u202e',
        action: '\u001b[31mRun unsafe-command\u001b[0m\nnow\u202e',
      });
      client.nonInteractive = nonInteractive;
      client.setArgv('ci', action);

      expect(await ci(client)).toBe(1);
      if (nonInteractive) {
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload.data.remoteMessage).toBe('Remote\\nmessage');
        expect(payload.data.action).toBe('Run unsafe-command\\nnow');
        expect(payload.message).not.toContain('Remote');
        expect(payload.hint).not.toContain('unsafe-command');
        expect(payload.next[0].command).not.toContain('unsafe-command');
      } else {
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('API: Remote\\nmessage');
        expect(stderr).toContain('API action: Run unsafe-command\\nnow');
        expect(stderr).not.toMatch(/[\u0007\u202e]/);
        expect(client.stdout.getFullOutput()).toBe('');
      }
    });

    it('preserves the selected remote and team without suggesting credentials', async () => {
      addUpstream();
      useFailure({
        status: 400,
        code: 'bad_request',
        action: 'Install GitHub App',
      });
      client.nonInteractive = true;
      client.setArgv(
        'ci',
        action,
        '--remote',
        'upstream',
        '--scope',
        'my-team',
        '--token',
        'secret'
      );

      expect(await ci(client)).toBe(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.next[0].command).toBe(
        `vercel ci ${action} --remote upstream --scope my-team`
      );
      expect(client.stdout.getFullOutput()).not.toContain('secret');
      expect(client.stdout.getFullOutput()).not.toContain('--token');
    });

    it('has a useful fallback without a server message', async () => {
      useFailure({ status: 400, code: 'bad_request', message: '' });
      client.setArgv('ci', action);

      expect(await ci(client)).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`Can't ${action} Vercel CI for vercel/next.js.`);
      expect(stderr).toContain('resolve the repository configuration');
      expect(stderr).not.toContain('undefined');
      expect(stderr).not.toContain('safe to repeat');
    });

    describe.each([
      false,
      true,
    ])('fallback (non-interactive: %s)', nonInteractive => {
      it.each([
        402, 422, 500, 503,
      ])('limits retry advice for HTTP %s', async status => {
        useFailure({ status, code: 'unmapped_error' });
        client.nonInteractive = nonInteractive;
        client.setArgv('ci', action);

        expect(await ci(client)).toBe(1);
        const stdout = client.stdout.getFullOutput();
        const stderr = client.stderr.getFullOutput();
        if (nonInteractive) {
          expect(JSON.parse(stdout).data.httpStatus).toBe(status);
          expect(stderr).toBe('');
        } else {
          expect(stderr).toContain(`HTTP status: ${status}`);
          expect(stdout).toBe('');
        }
        expect(`${stdout}${stderr}`.includes('safe to repeat')).toBe(
          status >= 500
        );
      });
    });
  });

  it('does not print a success receipt when updating settings fails', async () => {
    const calls = useSettings({
      enabled: !enabled,
      patchError: { status: 403, code: 'forbidden' },
    });
    client.setArgv('ci', action);

    expect(await ci(client)).toBe(1);
    expect(calls.getQuery).toMatchObject(REPO);
    expect(calls.patches).toEqual([
      { query: expect.objectContaining(REPO), body: { ciEnabled: enabled } },
    ]);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(`Can't ${action} Vercel CI for vercel/next.js.`);
    expect(stderr).not.toContain(receipt);
    expect(stderr).not.toContain('✓');
    expect(stderr).not.toContain('vercel ci list');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('explains that the repository must be connected on a 404', async () => {
    useSettingsError(404, 'not_found');
    client.setArgv('ci', action);

    expect(await ci(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      "Couldn't find vercel/next.js connected to a project on this team."
    );
  });

  it('rejects positional arguments', async () => {
    const calls = useCurrentSettings();
    client.nonInteractive = true;
    client.setArgv('ci', action, 'vercel/next.js');

    expect(await ci(client)).toBe(2);
    expect(calls.getQuery).toBeUndefined();
    expect(calls.patches).toHaveLength(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
    });
  });

  it.each([
    ['--format', 'yaml'],
    ['--json', '--format', 'text'],
  ])('rejects invalid output options before API requests: %j', async (...flags) => {
    const calls = useCurrentSettings();
    const select = vi.spyOn(client.input, 'select');
    client.nonInteractive = true;
    client.setArgv('ci', action, ...flags);

    expect(await ci(client)).toBe(2);
    expect(calls.getQuery).toBeUndefined();
    expect(calls.patches).toHaveLength(0);
    expect(select).not.toHaveBeenCalled();
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
    });
  });

  it.each([
    { flags: ['--json'], event: { key: 'flag:json', value: 'TRUE' } },
    {
      flags: ['--format', 'json'],
      event: { key: 'option:format', value: 'json' },
    },
  ])('tracks $flags telemetry without recording the remote name', async ({
    flags,
    event,
  }) => {
    execFileSync(
      'git',
      ['remote', 'add', 'private-remote', 'https://github.com/acme/app.git'],
      { cwd: client.cwd }
    );
    useCurrentSettings();
    client.setArgv('ci', action, '--remote', 'private-remote', ...flags);

    expect(await ci(client)).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: `subcommand:${action}`, value: action },
      event,
      { key: 'option:remote', value: '[REDACTED]' },
    ]);
  });

  it('requires a supported Git repository', async () => {
    client.cwd = createCiGitRepo({ remote: '' }).cwd;
    client.nonInteractive = true;
    client.setArgv('ci', action);

    expect(await ci(client)).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'git_repository_required',
    });
  });
});
