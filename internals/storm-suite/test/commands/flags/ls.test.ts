import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
  withoutTelemetry,
} from '../../../src/telemetry.ts';
import {
  expect,
  type Api,
  type ProxyRequestRecord,
  test,
} from '../../../src/test.ts';

function flagListRequests(r: {
  requests: readonly ProxyRequestRecord[];
}): ProxyRequestRecord[] {
  return r.requests.filter(
    req =>
      req.method === 'GET' &&
      /^\/v2\/projects\/[^/]+\/feature-flags\/flags$/.test(req.path)
  );
}

async function seedFlag(
  api: Api,
  projectId: string,
  { slug, description = '' }: { slug: string; description?: string }
): Promise<void> {
  const environments = {
    production: {
      revision: 0,
      active: false,
      pausedOutcome: { type: 'variant', variantId: 'off' },
      fallthrough: { type: 'variant', variantId: 'off' },
      rules: [],
      reuse: { active: false, environment: '' },
    },
    preview: {
      revision: 0,
      active: false,
      pausedOutcome: { type: 'variant', variantId: 'off' },
      fallthrough: { type: 'variant', variantId: 'off' },
      rules: [],
      reuse: { active: false, environment: '' },
    },
    development: {
      revision: 0,
      active: false,
      pausedOutcome: { type: 'variant', variantId: 'on' },
      fallthrough: { type: 'variant', variantId: 'on' },
      rules: [],
      reuse: { active: false, environment: '' },
    },
  };

  await api(
    `/v1/projects/${encodeURIComponent(projectId)}/feature-flags/flags`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        slug,
        kind: 'boolean',
        description,
        variants: [
          { id: 'off', value: false, label: 'Off' },
          { id: 'on', value: true, label: 'On' },
        ],
        environments,
      }),
    }
  );
}

describe('flags ls', () => {
  test('searches flags with --query / -q and preserves --query in pagination', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('flags-ls') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    await seedFlag(api, project.id, {
      slug: 'checkout-banner',
      description: 'Banner for checkout flow',
    });
    await seedFlag(api, project.id, {
      slug: 'checkout-modal',
      description: 'Modal for checkout flow',
    });
    await seedFlag(api, project.id, {
      slug: 'dark-mode',
      description: 'Theme toggle',
    });

    const page1 = await cli.run(
      ['flags', 'ls', '-q', 'checkout flow', '--limit', '1'],
      { cwd, env: TELEMETRY_DEBUG_ENV }
    );
    expect(page1.exitCode, page1.stderr).toBe(0);
    expectApiWrites(page1, []);
    expect(flagListRequests(page1).map(req => req.query)).toEqual([
      expect.objectContaining({
        state: 'active',
        limit: '1',
        search: 'checkout flow',
      }),
    ]);

    const stderr = withoutTelemetry(page1.stderr);
    const matchedOnPage1 = ['checkout-banner', 'checkout-modal'].filter(slug =>
      stderr.includes(slug)
    );
    expect(matchedOnPage1, stderr).toHaveLength(1);
    expect(stderr).not.toContain('dark-mode');

    const cursorMatch = stderr.match(
      /flags ls -q 'checkout flow' --limit 1 .*--next=(\S+)/
    );
    expect(cursorMatch, stderr).not.toBeNull();
    expect(stderr).toContain(`--scope ${team.slug}`);
    expectTelemetryEvents(page1, [
      { key: 'subcommand:ls', value: 'ls' },
      { key: 'option:state', value: 'active' },
      { key: 'option:query', value: '[REDACTED]' },
      { key: 'option:limit', value: '1' },
    ]);

    const cursor = cursorMatch?.[1];
    expect(cursor, stderr).toBeDefined();
    if (!cursor) {
      throw new Error(`Expected next-page cursor in stderr:\n${stderr}`);
    }
    const page2 = await cli.run(
      [
        'flags',
        'ls',
        '--query',
        'checkout flow',
        '--limit',
        '1',
        `--next=${cursor}`,
        '--json',
      ],
      { cwd }
    );
    expect(page2.exitCode, page2.stderr).toBe(0);
    expect(flagListRequests(page2).map(req => req.query)).toEqual([
      expect.objectContaining({
        state: 'active',
        limit: '1',
        search: 'checkout flow',
        cursor,
      }),
    ]);

    const page2Json = JSON.parse(page2.stdout) as {
      flags: Array<{ slug: string }>;
      pagination: { next: string | null };
    };
    expect(page2Json.flags).toHaveLength(1);
    const page2Slug = page2Json.flags[0]?.slug;
    expect(page2Slug).toBeDefined();
    expect([matchedOnPage1[0], page2Slug].sort()).toEqual([
      'checkout-banner',
      'checkout-modal',
    ]);
    expect(page2Json.pagination.next).toBeNull();

    const fullSearch = await cli.run(
      ['flags', 'ls', '--query', 'checkout', '--json'],
      { cwd }
    );
    expect(fullSearch.exitCode, fullSearch.stderr).toBe(0);
    const fullSearchJson = JSON.parse(fullSearch.stdout) as {
      flags: Array<{ slug: string }>;
    };
    expect(fullSearchJson.flags.map(f => f.slug).sort()).toEqual([
      'checkout-banner',
      'checkout-modal',
    ]);
    expect(fullSearchJson.flags.map(f => f.slug)).not.toContain('dark-mode');
  });

  test('rejects an empty --query before making any API request', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('flags-ls-invalid') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(['flags', 'ls', '--query', '   '], { cwd });
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(
      'The --query option must be between 1 and 256 characters.'
    );
    expect(flagListRequests(r)).toEqual([]);
    expectApiWrites(r, []);
  });
});
