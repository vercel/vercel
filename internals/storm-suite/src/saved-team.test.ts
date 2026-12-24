import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  readGlobalConfig,
  writeGlobalConfig,
} from '#storm/testserver/vercel-cli';
import { runFlags, SAVED_TEAM, saveCurrentTeam } from './saved-team.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function globalConfigDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'saved-team-'));
  dirs.push(dir);
  return dir;
}

describe('saveCurrentTeam', () => {
  test('writes the team id as currentTeam', async () => {
    const cli = { globalConfigDir: globalConfigDir() };
    await saveCurrentTeam(cli, { id: 'team_1' });
    expect(await readGlobalConfig(cli.globalConfigDir)).toEqual({
      currentTeam: 'team_1',
    });
  });

  test('replaces the rest of config.json', async () => {
    const cli = { globalConfigDir: globalConfigDir() };
    await writeGlobalConfig(cli.globalConfigDir, {
      usedBefore: true,
      currentTeam: 'team_old',
    });
    await saveCurrentTeam(cli, { id: 'team_new' });
    expect(await readGlobalConfig(cli.globalConfigDir)).toEqual({
      currentTeam: 'team_new',
    });
  });
});

describe('SAVED_TEAM', () => {
  test('reads the saved login and sends no --scope', () => {
    expect(SAVED_TEAM).toEqual({ auth: 'saved', scope: null });
  });
});

describe('runFlags', () => {
  test('repeats --api and --global-config as the CLI does', () => {
    expect(
      runFlags({ globalConfigDir: '/h/global-config' }, { url: 'http://p' })
    ).toBe('--api http://p --global-config /h/global-config');
  });
});
