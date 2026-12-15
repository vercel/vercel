import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import git from '../../../../src/commands/git';

const ensureLink = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/util/link/ensure-link', () => ({ ensureLink }));

// Linking an unlinked directory is unchanged by the approval: `--yes` still
// auto-confirms it, for everyone, as before. Only the disconnect is approved.
describe('git disconnect linking', () => {
  beforeEach(() => {
    client.reset();
    ensureLink.mockReset();
    // Stop right after the link, before anything is disconnected.
    ensureLink.mockResolvedValue(1);
  });

  it.each([
    [['--yes'], true],
    [[], false],
    [['--confirm-name', 'my-app'], false],
  ])('passes autoConfirm for %j as before', async (flags, autoConfirm) => {
    client.setArgv('git', 'disconnect', ...flags);

    await expect(git(client)).resolves.toEqual(1);
    expect(ensureLink).toHaveBeenCalledWith(
      'git',
      client,
      client.cwd,
      expect.objectContaining({ autoConfirm })
    );
  });

  it('still auto-confirms linking for an agent passing --yes', async () => {
    client.isAgent = true;
    client.nonInteractive = true;
    client.setArgv('git', 'disconnect', '--yes');

    await expect(git(client)).resolves.toEqual(1);
    expect(ensureLink).toHaveBeenCalledWith(
      'git',
      client,
      client.cwd,
      expect.objectContaining({ autoConfirm: true })
    );
  });
});
