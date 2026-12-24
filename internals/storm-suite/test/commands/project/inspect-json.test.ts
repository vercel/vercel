import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
  withoutTelemetry,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import { type ApiProject, patchProject } from './setup.ts';

// `vercel project inspect` with JSON output (src/commands/project/inspect.ts):
// the curated view, an invalid format, and the structured not-found error.
// Ports test/unit/commands/project/inspect.test.ts.

describe('project inspect JSON', () => {
  test('prints the same curated view for --format json, --format=json and --json', async ({
    login,
    cli,
    api,
  }) => {
    const name = uniqueName('inspect-json');
    const repo = uniqueName('private-repo');
    const { team, project } = await login({
      project: {
        name,
        framework: 'nextjs',
        git: { org: 'owner', repo },
      },
    });
    await patchProject(api, project.id, {
      sandbox: { region: 'sfo1', failoverRegions: ['cle1'] },
    });
    const stored = await api<ApiProject>(`/v9/projects/${project.id}`);
    const expected = {
      id: project.id,
      name,
      owner: { name: team.name, slug: team.slug },
      createdAt: stored.createdAt,
      rootDirectory: null,
      nodeVersion: stored.nodeVersion ?? null,
      framework: 'nextjs',
      buildCommand: null,
      outputDirectory: null,
      installCommand: null,
      repository: {
        provider: stored.link?.type,
        name: `owner/${repo}`,
        productionBranch: stored.link?.productionBranch ?? null,
      },
      sandbox: { region: 'sfo1', failoverRegions: ['cle1'] },
    };

    const variants: [string[], { key: string; value: string }][] = [
      [['--format', 'json'], { key: 'option:format', value: 'json' }],
      [['--format=json'], { key: 'option:format', value: 'json' }],
      [['--json'], { key: 'flag:json', value: 'TRUE' }],
    ];
    for (const [flags, event] of variants) {
      const label = flags.join(' ');
      const r = await cli.run(['project', 'inspect', name, ...flags], {
        env: TELEMETRY_DEBUG_ENV,
      });
      expect(r.exitCode, `${label}: ${r.stderr}`).toBe(0);
      // Exactly the curated fields. Of the Git link, only the provider, the
      // name and the production branch: no credentials and no Deploy Hooks.
      expect(JSON.parse(r.stdout), label).toEqual(expected);
      expect(r.stdout, label).not.toContain('gitCredentialId');
      expect(r.stdout, label).not.toContain('deployHooks');
      expect(withoutTelemetry(r.stderr), label).toBe('');
      expectApiWrites(r, []);
      expectTelemetryEvents(r, [
        { key: 'subcommand:inspect', value: 'inspect' },
        { key: 'argument:name', value: '[REDACTED]' },
        event,
      ]);
    }
  });

  test('exits 2 for an invalid format before reading the project', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run([
      'project',
      'inspect',
      'some-project',
      '--format',
      'yaml',
    ]);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain('Invalid output format: "yaml"');
    expect(r.requests.filter(req => req.path.includes('/projects'))).toEqual(
      []
    );
    expectApiWrites(r, []);
  });

  // https://github.com/vercel/vercel/issues/17732
  test('writes the complete project_not_found JSON to piped stdout', async ({
    login,
    cli,
  }) => {
    await login();
    // Agent runs and --non-interactive print the structured error on stdout.
    // Plain --format json prints the error on stderr and nothing on stdout.
    const agent = { CLAUDECODE: '1' };
    const variants: {
      label: string;
      args: string[];
      env?: Record<string, string>;
      json: boolean;
    }[] = [
      {
        label: 'agent + --format json',
        args: ['--format', 'json'],
        env: agent,
        json: true,
      },
      { label: 'agent, no flag', args: [], env: agent, json: true },
      {
        label: 'agent + --json --non-interactive',
        args: ['--json', '--non-interactive'],
        env: agent,
        json: true,
      },
      { label: '--format json', args: ['--format', 'json'], json: false },
      {
        label: '--json --non-interactive',
        args: ['--json', '--non-interactive'],
        json: true,
      },
    ];
    for (const v of variants) {
      const name = uniqueName('missing');
      const r = await cli.run(
        ['project', 'inspect', name, ...v.args],
        v.env ? { env: v.env } : {}
      );
      expect(r.exitCode, `${v.label}: ${r.stderr}`).toBe(1);
      if (!v.json) {
        // stdout must never hold a partial JSON document.
        if (r.stdout.trim() !== '') JSON.parse(r.stdout);
        expect(r.stderr, v.label).toContain(name);
        continue;
      }
      // A 512-byte cut would make this throw.
      expect(r.stdout.length, v.label).toBeGreaterThan(512);
      const body = JSON.parse(r.stdout) as {
        status: string;
        reason: string;
        message: string;
        next: unknown[];
      };
      expect(body.status, v.label).toBe('error');
      expect(body.reason, v.label).toBe('project_not_found');
      expect(body.message, v.label).toContain(name);
      expect(body.next.length, v.label).toBeGreaterThanOrEqual(3);
    }
  });
});
