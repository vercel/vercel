import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expect, test } from '../../../src/test.ts';

describe('alias set', () => {
  // https://github.com/vercel/vercel/issues/7585
  test('alias set <alias> with no deployment argument says a deployment argument is needed', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('alias') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(['alias', 'set', 'alias-demo'], { cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      "Couldn't find a deployment to alias. Please provide one as an argument."
    );
    expect(r.stderr).not.toContain('is not ready');
    expect(
      r.requests.some(q => q.method === 'POST' && q.url.includes('/aliases'))
    ).toBe(false);
  });
});
