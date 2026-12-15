import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { parseActionRequired, projectDir, projectRequests } from './setup.ts';

// The commands that link through `ensureLink` (src/util/link/ensure-link.ts)
// share its team selection. For a user on several teams with no `--scope`,
// each one stops under `--non-interactive` with the same `missing_scope`
// JSON as `vercel link` (teams.test.ts), before any project request.
//
// One parameterized port of the eight unit tests named "outputs
// action_required JSON and exits when not linked and multiple teams (no
// --scope)" (or, for `open`, "... when not linked (open uses ensureLink)"),
// in test/unit/commands/{pull,git,open,target,curl,httpstat,microfrontends}/.

const CALLERS: { command: string; args: string[] }[] = [
  { command: 'pull', args: ['pull'] },
  { command: 'git connect', args: ['git', 'connect'] },
  { command: 'git disconnect', args: ['git', 'disconnect'] },
  { command: 'open', args: ['open'] },
  { command: 'target list', args: ['target', 'list'] },
  { command: 'curl', args: ['curl', '/'] },
  { command: 'httpstat', args: ['httpstat', '/'] },
  { command: 'microfrontends pull', args: ['microfrontends', 'pull'] },
];

describe('ensureLink callers with several teams and no TTY', () => {
  test.for(
    CALLERS
  )('$command asks for --scope under --non-interactive', async ({
    command,
    args,
  }, { login, cli, tmpDir }) => {
    const {
      team,
      teams: [open],
    } = await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const cwd = projectDir(tmpDir(), uniqueName('callers'));

    const r = await cli.run([...args, '--non-interactive'], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, `${command}: ${r.stderr}`).toBe(1);
    const payload = parseActionRequired(r.stdout);
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'missing_scope',
      message:
        'Provide --scope explicitly. No default is applied in non-interactive mode.',
    });
    expect(payload.choices.map(c => c.name).sort()).toEqual(
      [team.slug, open.slug].sort()
    );
    expect(projectRequests(r.requests)).toEqual([]);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });
});
