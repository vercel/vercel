import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, openSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ConnectTpm,
  sealWithLinuxTpm,
  TpmAccessError,
  unsealWithLinuxTpm,
} from './linux-tpm';

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});

/** A TPM that answers every command with `rc`. */
function answering(...rcs: number[]) {
  const transmit = vi.fn(() => {
    const response = Buffer.alloc(10);
    response.writeUInt16BE(0x8001, 0);
    response.writeUInt32BE(10, 2);
    response.writeUInt32BE(rcs.shift() ?? 0x101, 6);
    return response;
  });
  const close = vi.fn();
  return { connect: () => ({ transmit, close }), transmit, close };
}

describe('the Linux TPM', () => {
  test("throws the TPM's response code, and closes the connection", () => {
    const tpm = answering(0x9a2);

    expect(() => sealWithLinuxTpm(Buffer.from('secret'), tpm.connect)).toThrow(
      'TPM2_CreatePrimary failed with 0x9a2.'
    );
    expect(tpm.close).toHaveBeenCalledTimes(1);
  });

  test("says so when this user can't open the TPM", () => {
    vi.mocked(openSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    });

    expect(() => sealWithLinuxTpm(Buffer.from('secret'))).toThrow(
      TpmAccessError
    );
    expect(openSync).toHaveBeenCalledWith('/dev/tpmrm0', 'r+');
  });

  test('sends a command again while the TPM is busy', () => {
    // TPM_RC_RETRY, TPM_RC_YIELDED, then TPM_RC_FAILURE.
    const tpm = answering(0x922, 0x908, 0x101);

    expect(() => sealWithLinuxTpm(Buffer.from('secret'), tpm.connect)).toThrow(
      'TPM2_CreatePrimary failed with 0x101.'
    );
    expect(tpm.transmit).toHaveBeenCalledTimes(3);
  });
});

// Runs the real TPM commands against swtpm (libtpms, the TPM 2.0 reference
// implementation) where it's installed: `apt install swtpm`. The Linux unit
// test jobs install it, so CI never skips these.
const hasSwtpm = (() => {
  try {
    execFileSync('swtpm', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test.runIf(process.env.CI && process.platform === 'linux')(
  'swtpm is installed in CI',
  () => {
    expect(hasSwtpm).toBe(true);
  }
);

// A TPM's command port speaks raw TPM commands. Tests are synchronous, like
// `/dev/tpmrm0`, so each command goes through a child process.
const SEND = `
const socket = require('net').connect(Number(process.argv[1]), '127.0.0.1');
const command = require('fs').readFileSync(0);
let response = Buffer.alloc(0);
socket.on('data', data => {
  response = Buffer.concat([response, data]);
  if (response.length >= 6 && response.length >= response.readUInt32BE(2)) {
    process.stdout.write(response);
    socket.destroy();
  }
});
socket.write(command);
`;

async function startSwtpm(): Promise<{
  connect: ConnectTpm;
  stop: () => Promise<void>;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'swtpm-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child: ChildProcess = spawn(
    'swtpm',
    [
      'socket',
      '--tpm2',
      '--tpmstate',
      `dir=${dir}`,
      '--server',
      `type=tcp,port=${port}`,
      '--ctrl',
      `type=tcp,port=${port + 1}`,
      '--flags',
      'not-need-init,startup-clear',
    ],
    { stdio: 'ignore' }
  );
  for (let i = 0; ; i++) {
    const listening = await new Promise<boolean>(resolve => {
      const socket = createConnection(port, '127.0.0.1');
      socket.on('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.on('error', () => resolve(false));
    });
    if (listening) break;
    if (i > 50) throw new Error("swtpm didn't start.");
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return {
    connect: () => ({
      transmit: command =>
        execFileSync(process.execPath, ['-e', SEND, String(port)], {
          input: command,
        }),
      close: () => {},
    }),
    stop: async () => {
      // swtpm writes its state into dir as it shuts down, so wait for it to
      // exit before removing dir.
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise(resolve => child.once('exit', resolve));
        child.kill();
        await exited;
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// TPM2_HierarchyChangeAuth: give the owner hierarchy a password.
function setOwnerPassword(connect: ConnectTpm, password: string): void {
  const auth = Buffer.from([0x40, 0, 0, 0x09, 0, 0, 0, 0, 0]);
  const newAuth = Buffer.concat([
    Buffer.from([0, password.length]),
    Buffer.from(password),
  ]);
  const body = Buffer.concat([
    Buffer.from([0x40, 0, 0, 0x01]),
    Buffer.from([0, 0, 0, auth.length]),
    auth,
    newAuth,
  ]);
  const header = Buffer.alloc(10);
  header.writeUInt16BE(0x8002, 0);
  header.writeUInt32BE(10 + body.length, 2);
  header.writeUInt32BE(0x129, 6);
  const response = connect().transmit(Buffer.concat([header, body]));
  expect(response.readUInt32BE(6)).toBe(0);
}

describe.runIf(hasSwtpm)('the Linux TPM, against swtpm', () => {
  let tpm: Awaited<ReturnType<typeof startSwtpm>>;
  let otherTpm: Awaited<ReturnType<typeof startSwtpm>>;
  let ownedTpm: Awaited<ReturnType<typeof startSwtpm>>;

  beforeAll(async () => {
    [tpm, otherTpm, ownedTpm] = await Promise.all([
      startSwtpm(),
      startSwtpm(),
      startSwtpm(),
    ]);
    setOwnerPassword(ownedTpm.connect, 'owner');
  });

  afterAll(async () => {
    await Promise.all([tpm?.stop(), otherTpm?.stop(), ownedTpm?.stop()]);
  });

  test('says why it fails when the owner hierarchy has a password', () => {
    expect(() => sealWithLinuxTpm(randomBytes(32), ownedTpm.connect)).toThrow(
      /^This TPM's owner hierarchy has a password, which the CLI doesn't use: TPM2_CreatePrimary failed with 0x9a2\.$/
    );
  });

  test('unseals what it sealed, which holds no copy of the secret', () => {
    const secret = randomBytes(32);

    const sealed = sealWithLinuxTpm(secret, tpm.connect);

    expect(sealed.private.includes(secret)).toBe(false);
    expect(sealed.public.includes(secret)).toBe(false);
    expect(unsealWithLinuxTpm(sealed, tpm.connect).equals(secret)).toBe(true);
    // Every time: the storage key is the same one each time.
    expect(unsealWithLinuxTpm(sealed, tpm.connect).equals(secret)).toBe(true);
  });

  test("can't be unsealed by another TPM", () => {
    const sealed = sealWithLinuxTpm(randomBytes(32), tpm.connect);

    expect(() => unsealWithLinuxTpm(sealed, otherTpm.connect)).toThrow(
      /^TPM2_Load failed with 0x[0-9a-f]+\.$/
    );
  });

  test("can't be unsealed once it's tampered with", () => {
    const sealed = sealWithLinuxTpm(randomBytes(32), tpm.connect);
    const tampered = Buffer.from(new Uint8Array(sealed.private));
    tampered[tampered.length - 1] ^= 1;

    expect(() =>
      unsealWithLinuxTpm(
        { public: sealed.public, private: tampered },
        tpm.connect
      )
    ).toThrow(/^TPM2_Load failed with 0x[0-9a-f]+\.$/);
  });
});
