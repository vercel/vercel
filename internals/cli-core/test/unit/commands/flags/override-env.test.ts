import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { base64url } from 'jose';
import flags from '../../../../src/commands/flags';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';

// Its own file: `@next/env` caches the first load for the whole process.
describe('flags override .env loading', () => {
  it('reads FLAGS_SECRET from .env without writing .env into process.env', async () => {
    const dir = setupTmpDir();
    const secret = base64url.encode(new Uint8Array(32).fill(1));
    writeFileSync(
      join(dir, '.env'),
      `FLAGS_SECRET=${secret}\nLD_PRELOAD=/tmp/evil.so\n`
    );
    const before = { ...process.env };

    client.cwd = dir;
    client.setArgv('flags', 'override', 'my-flag=true');
    const exitCode = await flags(client);

    expect(exitCode).toEqual(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Encrypted the overrides with the local FLAGS_SECRET'
    );
    expect(process.env).toEqual(before);
    expect(process.env.LD_PRELOAD).toBeUndefined();
  });
});
