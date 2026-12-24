import { describe, expect, it } from 'vitest';
import {
  blobTokenEnvKey,
  deriveProjectName,
  environmentTarget,
  isValidProjectName,
} from '../../../../src/commands/templates/names';

describe('template names', () => {
  it.each([
    ['site', 'site'],
    ['My.Site', 'my-site'],
    ['my___app', 'my-app'],
    ['--app--', 'app'],
    ['a'.repeat(120), 'a'.repeat(100)],
  ])('derives a project name the API accepts from %s', (repo, expected) => {
    const name = deriveProjectName(repo);
    expect(name).toBe(expected);
    expect(isValidProjectName(name!)).toBe(true);
  });

  it('derives nothing when the repository name has no usable characters', () => {
    expect(deriveProjectName('___')).toBeUndefined();
  });

  it('rejects names the API rejects', () => {
    expect(isValidProjectName('my---app')).toBe(false);
    expect(isValidProjectName('My-App')).toBe(false);
    expect(isValidProjectName('my_app.v2')).toBe(true);
    expect(isValidProjectName('..')).toBe(false);
    expect(isValidProjectName('-app')).toBe(false);
    expect(isValidProjectName('_app')).toBe(false);
  });

  it('builds Blob token keys and environment targets', () => {
    expect(blobTokenEnvKey()).toBe('BLOB_READ_WRITE_TOKEN');
    expect(blobTokenEnvKey('MEDIA')).toBe('MEDIA_READ_WRITE_TOKEN');
    expect(environmentTarget(true)).toBe('production');
    expect(environmentTarget(false)).toBe('preview');
  });
});
