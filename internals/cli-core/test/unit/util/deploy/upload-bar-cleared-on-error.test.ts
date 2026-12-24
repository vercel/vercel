import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Org, Project } from '@vercel-internals/types';

vi.mock('@vercel/client', async importOriginal => {
  const actual = await importOriginal<typeof import('@vercel/client')>();
  return { ...actual, createDeployment: vi.fn() };
});

import { createDeployment } from '@vercel/client';
import output from '../../../../src/output-manager';
import processDeployment from '../../../../src/util/deploy/process-deployment';
import type Now from '../../../../src/util';
import { client } from '../../../mocks/client';

type DeploymentEvent = { type: string; payload: unknown };

function fileCountEvent(): DeploymentEvent {
  const upload = Object.assign(new EventEmitter(), { bytesUploaded: 512 });
  const total = new Map([
    ['sha-a', { data: Buffer.alloc(1024), names: ['a'] }],
  ]);
  return {
    type: 'file-count',
    payload: { total, missing: ['sha-a'], uploads: [upload] },
  };
}

function runDeployment(now: Partial<Now>) {
  return processDeployment({
    now: now as Now,
    path: '/tmp/upload-bar-cleared-on-error',
    requestBody: { name: 'upload-bar-cleared-on-error' } as never,
    quiet: false,
    org: { type: 'user', id: 'user_1', slug: 'me' } as Org,
    prebuilt: false,
    projectName: 'upload-bar-cleared-on-error',
    isSettingUpProject: false,
    archive: 'tgz',
    linkedProject: {
      id: 'prj_1',
      name: 'upload-bar-cleared-on-error',
    } as Project,
  });
}

describe('processDeployment() upload progress', () => {
  let calls: string[];

  beforeEach(() => {
    calls = [];
    vi.spyOn(output, 'spinner').mockImplementation(message => {
      calls.push(`spinner:${message}`);
    });
    vi.spyOn(output, 'stopSpinner').mockImplementation(() => {
      calls.push('stopSpinner');
    });
    vi.spyOn(client, 'ensureAuthorized').mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(createDeployment).mockReset();
  });

  // https://github.com/vercel/vercel/issues/7466
  it('clears the upload bar when the upload throws', async () => {
    const uploadError = new Error('upload failed: socket hang up');
    vi.mocked(createDeployment).mockImplementation(async function* () {
      yield fileCountEvent();
      throw uploadError;
    } as unknown as typeof createDeployment);

    await expect(
      runDeployment({ _client: client, _token: 'token', _apiUrl: 'x' })
    ).rejects.toBe(uploadError);

    const uploadIndex = calls.findIndex(c => c.startsWith('spinner:Uploading'));
    expect(uploadIndex).toBeGreaterThanOrEqual(0);
    // The progress bar spinner is stopped after it was shown and nothing
    // re-renders it before the error reaches the caller.
    expect(calls.lastIndexOf('stopSpinner')).toBeGreaterThan(uploadIndex);
    expect(calls[calls.length - 1]).toBe('stopSpinner');
  });

  // https://github.com/vercel/vercel/issues/7466
  it('clears the upload bar when the deployment emits an error event', async () => {
    vi.mocked(createDeployment).mockImplementation(async function* () {
      yield fileCountEvent();
      yield {
        type: 'error',
        payload: { code: 'internal_error', message: 'boom' },
      };
    } as unknown as typeof createDeployment);

    const deploymentError = Object.assign(new Error('boom'), {
      code: 'internal_error',
    });
    const handleDeploymentError = vi.fn(async () => {
      // The upload bar must already be gone when the error is handled.
      calls.push('handleDeploymentError');
      return deploymentError;
    });

    await expect(
      runDeployment({
        _client: client,
        _token: 'token',
        _apiUrl: 'x',
        handleDeploymentError,
      } as unknown as Partial<Now>)
    ).rejects.toBe(deploymentError);

    const uploadIndex = calls.findIndex(c => c.startsWith('spinner:Uploading'));
    const handledIndex = calls.indexOf('handleDeploymentError');
    expect(uploadIndex).toBeGreaterThanOrEqual(0);
    expect(handledIndex).toBeGreaterThan(uploadIndex);
    expect(calls.slice(uploadIndex, handledIndex)).toContain('stopSpinner');
    expect(calls[calls.length - 1]).toBe('stopSpinner');
  });
});
