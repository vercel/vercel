import { describe, expect, test } from 'vitest';
import { createPublicKey, verify } from 'node:crypto';
import {
  createHardwareKey,
  deleteHardwareKey,
  hasSecurityChip,
  signWithHardwareKey,
} from './hardware-key';

// Runs the real Secure Enclave or TPM calls, unmocked, on the Mac and Windows
// CI runners, on Linux machines with a TPM, and on developers' machines. A
// machine without a usable chip (CI VMs often have none) must fail with the
// OS's or TPM's error, not with a broken binding, which shows up as a koffi
// error or a crash instead. On Linux, a user outside the tss group can't open
// the TPM.
//
// With REQUIRE_SECURITY_CHIP=1, the chip must work: the security chip
// workflow sets it on runners it knows have one, such as the Linux runner
// with swtpm attached as /dev/tpmrm0.
const OS_ERROR =
  /failed( with (error -?\d+|0x[0-9a-f]+))?\.$|^Your user can't open \/dev\/tpmrm0\./;
const REQUIRE_CHIP = process.env.REQUIRE_SECURITY_CHIP === '1';

test.runIf(REQUIRE_CHIP)('this machine has a security chip', () => {
  expect(hasSecurityChip()).toBe(true);
});

describe.runIf(hasSecurityChip())("the device's security chip", () => {
  test('seals a DPoP key that signs, or fails with an OS error', () => {
    let key: ReturnType<typeof createHardwareKey>;
    try {
      key = createHardwareKey();
    } catch (error) {
      if (REQUIRE_CHIP) {
        throw error;
      }
      expect((error as Error).message).toMatch(OS_ERROR);
      console.warn(`No usable security chip: ${(error as Error).message}`);
      return;
    }
    try {
      expect(key).not.toHaveProperty('d');
      const data = new Uint8Array([1, 2, 3]);
      const valid = verify(
        'sha256',
        data,
        {
          key: createPublicKey({
            key: { kty: 'EC', crv: 'P-256', x: key.x, y: key.y },
            format: 'jwk',
          }),
          dsaEncoding: 'ieee-p1363',
        },
        new Uint8Array(signWithHardwareKey(key, data))
      );
      expect(valid).toBe(true);
    } finally {
      deleteHardwareKey(key);
    }
  });
});
