import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import fs from 'fs-extra';
import { FileFsRef, streamToBuffer } from '@vercel/build-utils';
import { client } from '../../../mocks/client';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import deploy from '../../../../src/commands/deploy';
import { openFilesOnFirstRead } from '../../../../src/util/describe/lazy-file';

// Records each file that the lazy file references open, in order.
vi.mock('fs-extra', async importOriginal => {
  // `fs-extra` is CommonJS: its default export holds the same functions.
  const actual = await importOriginal<
    typeof import('fs-extra') & { default: typeof import('fs-extra') }
  >();
  const createReadStream = vi.fn(actual.createReadStream);
  return {
    ...actual,
    createReadStream,
    default: { ...actual.default, createReadStream },
  };
});

const deploymentId = 'dpl_abc123';
const opened = () =>
  vi.mocked(fs.createReadStream).mock.calls.map(([path]) => String(path));

// A stream that waits for a slot never ends. Without a timeout, a regression
// stops at the watchdog of the test run and not at a failed test.
describe.skipIf(process.platform === 'win32')(
  'deploy describe file opens',
  { timeout: 10_000 },
  () => {
    afterEach(() => {
      vi.mocked(fs.createReadStream).mockClear();
    });

    it('reads the files of two ZIPs at the same time', async () => {
      const cwd = setupTmpDir();
      const outputDir = join(cwd, '.vercel/output');
      await fs.outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: 'team_describe',
        projectId: 'prj_describe',
        settings: {},
      });
      await fs.outputJSON(join(outputDir, 'config.json'), { version: 3 });
      // Each function has more files than the 20 open-file slots.
      for (const name of ['a', 'b']) {
        const directory = join(outputDir, `functions/${name}.func`);
        await fs.outputJSON(join(directory, '.vc-config.json'), {
          runtime: 'nodejs22.x',
          handler: 'file-0.js',
        });
        for (let i = 0; i < 25; i++) {
          await fs.outputFile(join(directory, `file-${i}.js`), `// ${name}`);
        }
      }
      client.cwd = cwd;
      client.scenario.get(`/v3/env/pull/${deploymentId}`, (_req, res) => {
        res.json({
          env: {},
          buildEnv: {
            VERCEL_ENCRYPTED_ENV_FILENAME: '___vc_env',
            VERCEL_ENCRYPTED_ENV_CONTENT: Buffer.from('env').toString('base64'),
          },
        });
      });
      client.scenario.post(
        `/v2/deployments/${deploymentId}/builds/function-descriptors`,
        (req, res) => {
          res.json({
            descriptors: req.body.lambdas.map(
              (input: { path: string; lambda: { digest: string } }) => [
                {
                  FunctionName: `function-${input.path}`,
                  Environment: { Variables: {} },
                  Handler: 'index.handler',
                  Layers: [],
                  MemorySize: 1024,
                  Region: 'iad1',
                  ResolvableLayers: {},
                  Runtime: 'nodejs22.x',
                  Tags: {},
                },
              ]
            ),
          });
        }
      );
      client.setArgv(
        'deploy',
        'describe',
        '--deployment',
        deploymentId,
        '--aws-account-id',
        '123456789012'
      );

      await expect(deploy(client)).resolves.toBe(0);

      const zips = opened()
        .filter(path => path.includes('.func'))
        .map(path => (path.includes('a.func') ? 'a' : 'b'));
      expect(zips.filter(zip => zip === 'a')).toHaveLength(25);
      expect(zips.filter(zip => zip === 'b')).toHaveLength(25);
      // With eager file references, the first ZIP opens all its files before
      // the second ZIP opens one.
      expect(zips.indexOf('b')).toBeLessThan(zips.lastIndexOf('a'));
      expect(zips.indexOf('a')).toBeLessThan(zips.lastIndexOf('b'));
    });

    it('does not open a file when the consumer destroys the stream while it waits for a slot', async () => {
      const dir = setupTmpDir();
      const large = join(dir, 'large.bin');
      const waiting = join(dir, 'waiting.txt');
      // Larger than one stream chunk, so the first read does not end the file.
      await fs.outputFile(large, Buffer.alloc(512 * 1024, 1));
      await fs.outputFile(waiting, 'content');
      const stream = (fsPath: string) =>
        openFilesOnFirstRead({
          file: new FileFsRef({ fsPath }),
        }).file.toStream() as Readable;

      // Twenty streams read one chunk each, so they hold all the slots.
      const holders = [];
      for (let i = 0; i < 20; i++) {
        const holder = stream(large);
        await new Promise(resolve => holder.once('readable', resolve));
        holders.push(holder);
      }
      const waiter = stream(waiting);
      waiter.resume();
      await new Promise(resolve => setImmediate(resolve));
      waiter.destroy();
      for (const holder of holders) holder.destroy();

      // The slots are free again, and only this read opens the file.
      expect((await streamToBuffer(stream(waiting))).toString()).toBe(
        'content'
      );
      expect(opened().filter(path => path === waiting)).toHaveLength(1);
    });
  }
);
