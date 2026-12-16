import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readGlobalConfigFile,
  writeGlobalConfigFile,
} from '@vercel/cli-config';
import { getConfigFilePath } from '../../../../src/util/config/files';
import { resolveDeployWithoutCommand } from '../../../../src/util/deploy/deploy-without-command';
import { client } from '../../../mocks/client';

const QUESTION = 'Upload and deploy this directory?';

function savedAnswer() {
  return readGlobalConfigFile(getConfigFilePath()).deployWithoutCommand;
}

const ciInfo = vi.hoisted(() => ({ isCI: false }));
vi.mock('ci-info', () => ({ default: ciInfo }));

describe('resolveDeployWithoutCommand', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'vc-deploy-without-command-'));
    vi.stubEnv('CI', '');
    // An env link skips the question, so a runner's own values can't leak in.
    vi.stubEnv('VERCEL_ORG_ID', '');
    vi.stubEnv('VERCEL_PROJECT_ID', '');
    ciInfo.isCI = false;
    writeGlobalConfigFile(getConfigFilePath(), {
      telemetry: { enabled: false },
    });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });

  it('asks once in an unlinked directory and saves yes', async () => {
    const choice = resolveDeployWithoutCommand(client, directory);

    await expect(client.stderr).toOutput(QUESTION);
    client.stdin.write('y\n');

    await expect(choice).resolves.toBe('asked-yes');
    expect(client.config.deployWithoutCommand).toBe(true);
    // Link setup, which runs next, skips the row it would repeat.
    expect(client.shownDirectory).toBe(directory);
    expect(savedAnswer()).toBe(true);
    expect(client.stderr.getFullOutput()).toContain(
      'To change this, run `vercel version deploy-without-command disable`.'
    );
  });

  it('saves no, and defaults to no', async () => {
    const choice = resolveDeployWithoutCommand(client, directory);

    await expect(client.stderr).toOutput(QUESTION);
    client.stdin.write('\n');

    await expect(choice).resolves.toBe('asked-no');
    expect(client.config.deployWithoutCommand).toBe(false);
    expect(savedAnswer()).toBe(false);
    expect(client.stderr.getFullOutput()).toContain(
      'To change this, run `vercel version deploy-without-command enable`.'
    );
    expect(client.stderr.getFullOutput()).not.toContain('config.json');
  });

  // Like every `confirm` prompt, `y…` is yes and `n…` is no. Anything else
  // asks again instead of saving the default.
  it.each([
    'maybe',
    'okay',
    'my',
    '?',
  ])('asks again after %j and saves nothing', async answer => {
    const choice = resolveDeployWithoutCommand(client, directory);

    await expect(client.stderr).toOutput(QUESTION);
    client.stdin.write(`${answer}\n`);
    await expect(client.stderr).toOutput('Type y to deploy or n not to.');
    expect(savedAnswer()).toBeUndefined();
    expect(client.config.deployWithoutCommand).toBeUndefined();
    client.stdin.write('\x15n\n');

    await expect(choice).resolves.toBe('asked-no');
  });

  it.each([
    ['Y', 'asked-yes'],
    ['YES', 'asked-yes'],
    ['yeah', 'asked-yes'],
    ['N', 'asked-no'],
    ['nope', 'asked-no'],
  ])('takes %j like confirm does', async (answer, expected) => {
    const choice = resolveDeployWithoutCommand(client, directory);

    await expect(client.stderr).toOutput(QUESTION);
    client.stdin.write(`${answer}\n`);

    await expect(choice).resolves.toBe(expected);
  });

  it('asks again until the answer is yes or no', async () => {
    const choice = resolveDeployWithoutCommand(client, directory);

    await expect(client.stderr).toOutput(QUESTION);
    client.stdin.write('maybe\n');
    await expect(client.stderr).toOutput('Type y to deploy or n not to.');
    expect(savedAnswer()).toBeUndefined();
    client.stdin.write('\x15yes\n');

    await expect(choice).resolves.toBe('asked-yes');
    expect(savedAnswer()).toBe(true);
  });

  it.each([
    [true, 'saved-yes'],
    [false, 'saved-no'],
  ] as const)('follows a saved %s without asking', async (saved, expected) => {
    client.config = { deployWithoutCommand: saved };

    await expect(resolveDeployWithoutCommand(client, directory)).resolves.toBe(
      expected
    );
    expect(client.stderr.getFullOutput()).not.toContain(QUESTION);
    expect(savedAnswer()).toBeUndefined();
  });

  it('says why it shows help after a saved no', async () => {
    client.config = { deployWithoutCommand: false };

    await resolveDeployWithoutCommand(client, directory);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      'shows help because you chose not to deploy without a command. To deploy, run `vercel deploy`.'
    );
    expect(stderr).toContain(
      'To change this, run `vercel version deploy-without-command enable`.'
    );
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('says nothing extra after a saved yes', async () => {
    client.config = { deployWithoutCommand: true };

    await resolveDeployWithoutCommand(client, directory);

    expect(client.stderr.getFullOutput()).not.toContain('shows help because');
  });

  it('deploys without asking in a linked directory', async () => {
    await mkdir(join(directory, '.vercel'));
    await writeFile(
      join(directory, '.vercel', 'project.json'),
      JSON.stringify({ orgId: 'team_1', projectId: 'prj_1' })
    );

    await expect(resolveDeployWithoutCommand(client, directory)).resolves.toBe(
      'not-asked'
    );
    expect(client.stderr.getFullOutput()).not.toContain(QUESTION);
    expect(client.config.deployWithoutCommand).toBeUndefined();
  });

  it('deploys without asking when VERCEL_ORG_ID and VERCEL_PROJECT_ID link it', async () => {
    vi.stubEnv('VERCEL_ORG_ID', 'team_1');
    vi.stubEnv('VERCEL_PROJECT_ID', 'prj_1');

    await expect(resolveDeployWithoutCommand(client, directory)).resolves.toBe(
      'not-asked'
    );
    expect(client.stderr.getFullOutput()).not.toContain(QUESTION);
  });

  it('asks when only one of VERCEL_ORG_ID and VERCEL_PROJECT_ID is set', async () => {
    vi.stubEnv('VERCEL_ORG_ID', 'team_1');
    vi.stubEnv('VERCEL_PROJECT_ID', '');

    const choice = resolveDeployWithoutCommand(client, directory);
    await expect(client.stderr).toOutput(QUESTION);
    client.stdin.write('n\n');
    await expect(choice).resolves.toBe('asked-no');
  });

  it('deploys without asking in non-interactive mode', async () => {
    client.nonInteractive = true;

    await expect(resolveDeployWithoutCommand(client, directory)).resolves.toBe(
      'not-asked'
    );
    expect(client.stderr.getFullOutput()).not.toContain(QUESTION);
    expect(client.config.deployWithoutCommand).toBeUndefined();
  });

  it('deploys without asking when an agent runs it in a terminal', async () => {
    client.isAgent = true;

    await expect(resolveDeployWithoutCommand(client, directory)).resolves.toBe(
      'not-asked'
    );
    expect(client.stderr.getFullOutput()).not.toContain(QUESTION);
    expect(client.config.deployWithoutCommand).toBeUndefined();
  });

  // Jenkins and Azure Pipelines don't set `CI`; `ci-info` detects them.
  it('never asks in CI that only ci-info detects, even with a terminal', async () => {
    ciInfo.isCI = true;

    await expect(resolveDeployWithoutCommand(client, directory)).resolves.toBe(
      'not-asked'
    );
    expect(client.stderr.getFullOutput()).not.toContain(QUESTION);
    expect(client.config.deployWithoutCommand).toBeUndefined();
  });

  it.each([
    [
      'non-interactive mode',
      () => {
        client.nonInteractive = true;
      },
    ],
    [
      'piped stdin',
      () => {
        client.stdin.isTTY = false;
      },
    ],
    [
      'no terminal for stderr',
      () => {
        client.stderr.isTTY = false;
      },
    ],
    [
      'an agent in a terminal',
      () => {
        client.isAgent = true;
      },
    ],
  ])('deploys after a saved no in %s', async (_, setUp) => {
    setUp();
    client.config = { deployWithoutCommand: false };

    await expect(resolveDeployWithoutCommand(client, directory)).resolves.toBe(
      'not-asked'
    );
  });

  it('deploys in CI even when the saved answer is no', async () => {
    ciInfo.isCI = true;
    client.config = { deployWithoutCommand: false };

    await expect(resolveDeployWithoutCommand(client, directory)).resolves.toBe(
      'not-asked'
    );
  });

  it('deploys without asking in CI', async () => {
    vi.stubEnv('CI', '1');

    await expect(resolveDeployWithoutCommand(client, directory)).resolves.toBe(
      'not-asked'
    );
    expect(client.stderr.getFullOutput()).not.toContain(QUESTION);
    expect(client.config.deployWithoutCommand).toBeUndefined();
  });

  it.each([
    ['y', true],
    ['n', false],
  ])('saves %s to config.json and keeps the other keys', async (key, saved) => {
    writeGlobalConfigFile(getConfigFilePath(), {
      currentTeam: 'team_saved',
      telemetry: { enabled: false },
    });
    // Like startup: load the file, including the saved team.
    client.updateConfig(readGlobalConfigFile(getConfigFilePath()));

    const choice = resolveDeployWithoutCommand(client, directory);
    await expect(client.stderr).toOutput(QUESTION);
    client.stdin.write(`${key}\n`);
    await choice;

    expect(readGlobalConfigFile(getConfigFilePath())).toEqual({
      currentTeam: 'team_saved',
      telemetry: { enabled: false },
      deployWithoutCommand: saved,
    });
  });

  it('deploys without asking when stdin is piped', async () => {
    client.stdin.isTTY = false;

    await expect(resolveDeployWithoutCommand(client, directory)).resolves.toBe(
      'not-asked'
    );
    expect(client.stderr.getFullOutput()).not.toContain(QUESTION);
    expect(client.config.deployWithoutCommand).toBeUndefined();
  });

  it('still asks on stderr when stdout is redirected', async () => {
    client.stdout.isTTY = false;

    const choice = resolveDeployWithoutCommand(client, directory);
    await expect(client.stderr).toOutput(QUESTION);
    client.stdin.write('n\n');

    await expect(choice).resolves.toBe('asked-no');
    expect(client.stdout.getFullOutput()).not.toContain(QUESTION);
  });

  it('saves nothing when the question is canceled with Ctrl+C', async () => {
    // What the prompt throws on Ctrl+C.
    vi.spyOn(client.input, 'text').mockRejectedValueOnce(
      new Error('User force closed the prompt with 0 null')
    );

    await expect(resolveDeployWithoutCommand(client, directory)).resolves.toBe(
      'canceled'
    );
    expect(client.config.deployWithoutCommand).toBeUndefined();
    expect(savedAnswer()).toBeUndefined();
  });

  it('saves nothing when the question is canceled with Escape', async () => {
    const choice = resolveDeployWithoutCommand(client, directory);
    await expect(client.stderr).toOutput(QUESTION);
    client.stdin.write('\x1b');

    await expect(choice).resolves.toBe('canceled');
    expect(client.config.deployWithoutCommand).toBeUndefined();
    expect(savedAnswer()).toBeUndefined();
  });

  it('keeps changes made to config.json while the question was open', async () => {
    client.updateConfig(readGlobalConfigFile(getConfigFilePath()));

    const choice = resolveDeployWithoutCommand(client, directory);
    await expect(client.stderr).toOutput(QUESTION);
    // Another tab runs `vercel switch` while the question waits.
    writeGlobalConfigFile(getConfigFilePath(), {
      ...readGlobalConfigFile(getConfigFilePath()),
      currentTeam: 'team_switched',
    });
    client.stdin.write('y\n');
    await choice;

    expect(readGlobalConfigFile(getConfigFilePath())).toEqual({
      telemetry: { enabled: false },
      currentTeam: 'team_switched',
      deployWithoutCommand: true,
    });
  });

  it('warns instead of failing when config.json cannot be written', async () => {
    // A directory where config.json should be fails the write on every
    // platform; a read-only directory doesn't block writes on Windows.
    const configPath = getConfigFilePath();
    await rm(configPath, { force: true });
    await mkdir(configPath);
    try {
      const choice = resolveDeployWithoutCommand(client, directory);
      await expect(client.stderr).toOutput(QUESTION);
      client.stdin.write('y\n');

      await expect(choice).resolves.toBe('asked-yes');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Couldn't save your answer, so `vercel` will ask again next time."
      );
      expect(stderr).not.toContain('EISDIR');
      expect(stderr).not.toContain('Saved.');
    } finally {
      await rm(configPath, { recursive: true, force: true });
    }
  });
});
