import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { readConfigFile } from '../src/read-config-file';

describe('readConfigFile', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'frameworks-config-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it.each(['yaml', 'yml'])(
    'reads a .%s config after a missing candidate',
    async extension => {
      const file = join(dir, 'config.' + extension);
      await writeFile(
        file,
        'defaults: &defaults\n  port: 3000\nserver:\n  <<: *defaults\n  enabled: true\n'
      );

      const config = await readConfigFile([join(dir, 'missing.json'), file]);
      expect(config).toEqual({
        defaults: { port: 3000 },
        server: { port: 3000, enabled: true },
      });
    }
  );

  it('identifies the file when YAML parsing fails', async () => {
    const file = join(dir, 'invalid.yaml');
    await writeFile(file, 'server: [');
    await expect(readConfigFile(file)).rejects.toThrow('invalid.yaml');
  });
});
