import { describe, expect, it } from 'vitest';
import {
  formatRepository,
  getRepositoryName,
  type AnyProjectLink,
} from '../../../../src/util/git/connected-repository';

// The link shapes are those of `GET /v9/projects/{idOrName}`.
const gitlabLink = {
  type: 'gitlab',
  projectId: '42',
  projectName: 'Web',
  projectNamespace: 'acme',
  projectNameWithNamespace: 'Acme / Web',
  projectUrl: 'https://gitlab.com/acme/web',
};
const bitbucketLink = {
  type: 'bitbucket',
  name: 'Web',
  owner: 'acme',
  slug: 'web',
  uuid: '{1}',
  workspaceUuid: '{2}',
};

describe('getRepositoryName()', () => {
  it.each([
    ['GitHub', { type: 'github', org: 'acme', repo: 'web' }, 'acme/web'],
    [
      'GitHub with limited access',
      { type: 'github-limited', org: 'acme', repo: 'web' },
      'acme/web',
    ],
    [
      'GitHub Enterprise Server',
      {
        type: 'github-custom-host',
        host: 'ghe.example.com',
        org: 'acme',
        repo: 'web',
      },
      'acme/web',
    ],
    ['Vercel', { type: 'vercel', org: 'acme', repo: 'web' }, 'acme/web'],
    ['GitLab, from the path of projectUrl', gitlabLink, 'acme/web'],
    [
      'GitLab with nested groups',
      { ...gitlabLink, projectUrl: 'https://gitlab.com/acme/apps/web/' },
      'acme/apps/web',
    ],
    ['Bitbucket', bitbucketLink, 'acme/web'],
  ])('names a %s repository', (_name, link, expected) => {
    expect(getRepositoryName(link)).toEqual(expected);
  });

  it.each([
    ['a GitHub link without a repo', { type: 'github', org: 'acme' }],
    [
      'a GitLab link with a projectUrl that is not a URL',
      { ...gitlabLink, projectUrl: 'not a url' },
    ],
    ['a GitLab link without a projectUrl', { type: 'gitlab' }],
    ['a Bitbucket link without a slug', { type: 'bitbucket', owner: 'acme' }],
    ['an unknown provider with no name', { type: 'other' }],
  ])('returns null for %s', (_name, link) => {
    expect(getRepositoryName(link as AnyProjectLink)).toBeNull();
  });

  it('never returns a name that contains "undefined"', () => {
    for (const link of [
      gitlabLink,
      bitbucketLink,
      { type: 'gitlab' },
      { type: 'bitbucket' },
      { type: 'github' },
      { type: 'github', org: 'acme' },
      { type: 'github', repo: 'web' },
    ]) {
      expect(getRepositoryName(link) ?? '').not.toContain('undefined');
    }
  });
});

describe('formatRepository()', () => {
  it('returns null when the project has no Git connection', () => {
    expect(formatRepository(undefined)).toBeNull();
  });

  it('returns the provider, the name and the production branch', () => {
    expect(
      formatRepository({ ...gitlabLink, productionBranch: 'main' })
    ).toEqual({
      provider: 'gitlab',
      name: 'acme/web',
      productionBranch: 'main',
    });
    expect(formatRepository(bitbucketLink)).toEqual({
      provider: 'bitbucket',
      name: 'acme/web',
      productionBranch: null,
    });
  });
});
