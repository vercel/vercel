import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunJournal } from '../../../../src/commands/templates/journal';
import { template } from './fixture';
import { TemplateError } from '../../../../src/commands/templates/errors';

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'template-journal-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
const state = {
  teamId: 'team',
  repo: 'acme/site',
  public: false,
  production: false,
  template,
  sourceUrl: 'https://github.com/acme/source/tree/abc',
  sourceSha: 'abc',
  configHash: 'hash',
};

describe('deployment recovery', () => {
  it('verifies a completed mutation instead of repeating it after reload', async () => {
    const journal = await RunJournal.create(directory, state);
    const create = vi.fn(async () => ({ id: 'project' }));
    const verify = vi.fn(async () => {});
    await journal.step('project', create, verify);
    const resumed = await RunJournal.load(directory, journal.state.id);
    expect(await resumed.step('project', create, verify)).toEqual({
      id: 'project',
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith({ id: 'project' });
  });
  it.each([
    400, 401, 403, 404, 422,
  ])('allows retry after a rejected HTTP %s mutation', async status => {
    const journal = await RunJournal.create(directory, state);
    const failure = { status };
    const create = vi
      .fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue({ id: 'resource' });
    await expect(journal.step('resource', create, async () => {})).rejects.toBe(
      failure
    );
    const resumed = await RunJournal.load(directory, journal.state.id);
    expect(resumed.state.pending).toBeUndefined();
    await expect(
      resumed.step('resource', create, async () => {})
    ).resolves.toEqual({ id: 'resource' });
    expect(create).toHaveBeenCalledTimes(2);
  });
  it.each([
    new Error('connection lost'),
    { status: 408 },
    { status: 409 },
    { status: 429 },
    { status: 500 },
    { status: 503 },
    new TemplateError('copy_unverified', 'No receipt'),
  ])('persists an uncertain outcome and never retries it: %j', async failure => {
    const journal = await RunJournal.create(directory, state);
    const create = vi.fn().mockRejectedValue(failure);
    await expect(
      journal.step('repository', create, async () => {})
    ).rejects.toBe(failure);
    const resumed = await RunJournal.load(directory, journal.state.id);
    await expect(
      resumed.step('repository', create, async () => {})
    ).rejects.toMatchObject({ reason: 'unknown_outcome' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(
        await readFile(join(directory, `${journal.state.id}.json`), 'utf8')
      ).pending
    ).toBe('repository');
  });
  it('does not record a pending write when its precondition fails', async () => {
    const journal = await RunJournal.create(directory, state);
    const create = vi.fn(async () => ({ id: 'resource' }));
    const check = vi
      .fn()
      .mockRejectedValueOnce(
        new TemplateError('connect_setup_required', 'Enable triggers.')
      )
      .mockResolvedValue(undefined);
    await expect(
      journal.step('resource', create, async () => {}, check)
    ).rejects.toMatchObject({ reason: 'connect_setup_required' });
    expect(create).not.toHaveBeenCalled();
    const resumed = await RunJournal.load(directory, journal.state.id);
    expect(resumed.state.pending).toBeUndefined();
    await expect(
      resumed.step('resource', create, async () => {}, check)
    ).resolves.toEqual({ id: 'resource' });
    expect(create).toHaveBeenCalledOnce();
  });
  it('rejects concurrent runners and releases the lock', async () => {
    const journal = await RunJournal.create(directory, state);
    await journal.withLock(async () => {
      await expect(journal.withLock(async () => {})).rejects.toMatchObject({
        reason: 'run_locked',
      });
    });
    await journal.withLock(async () => {});
  });
  it('recovers a dead process lock without retrying its uncertain mutation', async () => {
    const journal = await RunJournal.create(directory, state);
    const child = spawn(process.execPath, [
      '-e',
      'setInterval(() => {}, 1000)',
    ]);
    try {
      const file = join(directory, `${journal.state.id}.lock`);
      await mkdir(file);
      await writeFile(
        join(file, 'owner.json'),
        JSON.stringify({
          pid: child.pid,
          token: 'dead-generation',
          createdAt: Date.now(),
        })
      );
      journal.state.pending = 'repository';
      await journal.save();
      await expect(journal.withLock(async () => {})).rejects.toMatchObject({
        reason: 'run_locked',
      });
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
      const mutate = vi.fn();
      await journal.withLock(async () => {
        const resumed = await RunJournal.load(directory, journal.state.id);
        await expect(
          resumed.step('repository', mutate, async () => {})
        ).rejects.toMatchObject({ reason: 'unknown_outcome' });
      });
      expect(mutate).not.toHaveBeenCalled();
      await journal.withLock(async () => {});
    } finally {
      child.kill();
    }
  });
  it('keeps legacy PID locks actionable rather than deleting them', async () => {
    const journal = await RunJournal.create(directory, state);
    const file = join(directory, `${journal.state.id}.lock`);
    await writeFile(file, String(process.pid));
    const action = vi.fn();
    await expect(journal.withLock(action)).rejects.toMatchObject({
      reason: 'run_locked',
      data: { lockFile: file },
    });
    expect(action).not.toHaveBeenCalled();
    expect(await readFile(file, 'utf8')).toBe(String(process.pid));
  });
  it('keeps a successful write pending when its follow-up read is rejected', async () => {
    const journal = await RunJournal.create(directory, state);
    const create = vi.fn(async (markApplied: () => void) => {
      markApplied();
      throw { status: 404 };
    });
    await expect(
      journal.step('source', create, async () => {})
    ).rejects.toMatchObject({ status: 404 });
    const resumed = await RunJournal.load(directory, journal.state.id);
    await expect(
      resumed.step('source', create, async () => {})
    ).rejects.toMatchObject({ reason: 'unknown_outcome' });
    expect(create).toHaveBeenCalledOnce();
  });
  it('only reconciles an uncertain write after verifying the explicit receipt', async () => {
    const journal = await RunJournal.create(directory, state);
    const create = vi.fn(async () => {
      throw new Error('connection lost');
    });
    await expect(
      journal.step('repository', create, async () => {})
    ).rejects.toThrow();
    journal.reconciliation = {
      operation: 'repository',
      receipt: { id: 'repo-created' },
    };
    const verify = vi.fn(async () => {});
    expect(await journal.step('repository', create, verify)).toEqual({
      id: 'repo-created',
    });
    expect(verify).toHaveBeenCalledWith({ id: 'repo-created' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(journal.state.pending).toBeUndefined();
  });
  it('reports missing run journals with the original ID and recovery instructions', async () => {
    const id = randomUUID();
    await expect(RunJournal.load(directory, id)).rejects.toMatchObject({
      reason: 'invalid_run',
      actionRequired: true,
      message: expect.stringContaining('No recorded deployment run'),
      data: { runId: id },
    });
  });
  it('reports malformed run journals without exposing their contents', async () => {
    const id = randomUUID();
    await writeFile(join(directory, `${id}.json`), 'secret-invalid-journal');
    await expect(RunJournal.load(directory, id)).rejects.toMatchObject({
      reason: 'invalid_run',
      message: expect.not.stringContaining('secret-invalid-journal'),
      data: { runId: id },
    });
  });
  it('rejects path traversal in run IDs', async () => {
    await expect(RunJournal.load(directory, '../auth')).rejects.toMatchObject({
      reason: 'invalid_arguments',
    });
  });
});
