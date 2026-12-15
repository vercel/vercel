import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import firewall from '../../../../src/commands/firewall';
import { useUser } from '../../../mocks/user';
import {
  useListFirewallConfigs,
  useActivateConfig,
  usePatchDraft,
  capturedRequests,
  createConfig,
  createRule,
  lastPatchBody,
} from '../../../mocks/firewall';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

const deprecation =
  '--yes is deprecated for this command. It only skips the offer to publish, so the change stays a draft. Remove it.';

// `rules enable` needs inactive rules (3 and 6), `rules disable` active ones.
const cases = [
  { verb: 'enable', rules: [3, 6], active: true },
  { verb: 'disable', rules: [1, 2], active: false },
] as const;

describe.each(cases)('firewall rules $verb --yes', ({
  verb,
  rules,
  active,
}) => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'firewall-test-project',
      name: 'firewall-test',
    });
    client.cwd = setupUnitFixture('commands/firewall');
    for (const key of Object.keys(capturedRequests)) {
      delete (capturedRequests as Record<string, unknown>)[key];
    }
    useListFirewallConfigs(
      createConfig({ rules: rules.map(createRule) }),
      null
    );
    usePatchDraft();
    useActivateConfig();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const [first] = rules;

  it('still stages the change as a draft without asking, and warns', async () => {
    const confirm = vi.spyOn(client.input, 'confirm');
    client.setArgv('firewall', 'rules', verb, `Test Rule ${first}`, '--yes');

    expect(await firewall(client)).toBe(0);
    expect(lastPatchBody.value.active).toBe(active);
    expect(confirm).not.toHaveBeenCalled();
    expect(capturedRequests.activate).toBeUndefined();
    expect(client.stderr.getFullOutput()).toContain(deprecation);
  });

  it('names -y in the warning when that is what was typed', async () => {
    client.setArgv('firewall', 'rules', verb, `Test Rule ${first}`, '-y');

    expect(await firewall(client)).toBe(0);
    expect(lastPatchBody.value.active).toBe(active);
    expect(capturedRequests.activate).toBeUndefined();
    expect(client.stderr.getFullOutput()).toContain(
      '-y is deprecated for this command. It only skips the offer to publish, so the change stays a draft. Remove it.'
    );
  });

  it("doesn't warn without --yes", async () => {
    client.stdin.isTTY = false;
    client.setArgv('firewall', 'rules', verb, `Test Rule ${first}`);

    expect(await firewall(client)).toBe(0);
    expect(lastPatchBody.value.active).toBe(active);
    expect(capturedRequests.activate).toBeUndefined();
    expect(client.stderr.getFullOutput()).not.toContain('deprecated');
  });

  it('names each rule without --yes when the name matches several', async () => {
    client.nonInteractive = true;
    client.setArgv('firewall', 'rules', verb, 'Test Rule', '--non-interactive');
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit');
    }) as () => never);

    await expect(firewall(client)).rejects.toThrow('exit');
    expect(exit).toHaveBeenCalled();
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.reason).toBe('ambiguous_match');
    expect(payload.next.map((n: { command: string }) => n.command)).toEqual(
      rules.map(index =>
        expect.stringContaining(
          `firewall rules ${verb} "rule_${String(index).padStart(3, '0')}"`
        )
      )
    );
    for (const next of payload.next) {
      expect(next.command).not.toContain('--yes');
    }
  });

  it.each([
    ['--yes'],
    ['-y'],
  ])('leaves %s out of the next steps when the name matches several', async flag => {
    client.nonInteractive = true;
    client.setArgv(
      'firewall',
      'rules',
      verb,
      'Test Rule',
      '--non-interactive',
      flag
    );
    vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit');
    }) as () => never);

    await expect(firewall(client)).rejects.toThrow('exit');
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.reason).toBe('ambiguous_match');
    expect(payload.next).toHaveLength(rules.length);
    for (const next of payload.next) {
      const tokens = next.command.split(' ');
      expect(tokens).not.toContain('--yes');
      expect(tokens).not.toContain('-y');
    }
  });

  it.each([['--yes'], ['-y']])('records %s in telemetry', async flag => {
    client.setArgv('firewall', 'rules', verb, `Test Rule ${first}`, flag);

    expect(await firewall(client)).toBe(0);
    expect(client.telemetryEventStore.readonlyEvents).toContainEqual(
      expect.objectContaining({ key: 'flag:yes', value: 'TRUE' })
    );
  });

  it("doesn't record flag:yes without it", async () => {
    client.stdin.isTTY = false;
    client.setArgv('firewall', 'rules', verb, `Test Rule ${first}`);

    expect(await firewall(client)).toBe(0);
    expect(
      client.telemetryEventStore.readonlyEvents.map(
        (event: { key: string }) => event.key
      )
    ).not.toContain('flag:yes');
  });
});
