import { describe, expect, test } from 'vitest';
import type { NodejsLambda } from '@vercel/build-utils';
import { build } from '../../src';
import { normalizePath, prepareFilesystem } from './test-utils';

describe('nested package.json tracing', () => {
  // https://github.com/vercel/vercel/issues/2840
  test('traces root dependencies into the function when api/package.json is empty', async () => {
    const filesystem = await prepareFilesystem(
      {
        'package.json': JSON.stringify({
          name: 'nested-package-json',
          dependencies: { 'basic-auth': '2.0.1' },
        }),
        'node_modules/basic-auth/package.json': JSON.stringify({
          name: 'basic-auth',
          version: '2.0.1',
          main: 'index.js',
        }),
        'node_modules/basic-auth/index.js': `module.exports = req => ({ name: 'user', req });`,
        'api/package.json': '{}',
        'api/index.js': `
          const auth = require('basic-auth');
          module.exports = (req, res) => res.end(auth(req).name);
        `,
      },
      'vercel-node-nested-package-json'
    );

    const result = await build({
      ...filesystem,
      entrypoint: 'api/index.js',
      considerBuildCommand: true,
      config: { projectSettings: { installCommand: '' } },
      meta: { skipDownload: true },
    });

    const lambda = result.output as NodejsLambda;
    const files = Object.keys(lambda.files ?? {}).map(normalizePath);

    expect(normalizePath(lambda.handler)).toBe('api/index.js');
    expect(files).toContain('api/index.js');
    expect(files).toContain('node_modules/basic-auth/index.js');
    expect(files).toContain('node_modules/basic-auth/package.json');
  });
});
