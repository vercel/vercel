import { describe, expect, it } from 'vitest';
import { assertVercelSignature } from '../../../scripts/authenticode.mjs';

// What Get-AuthenticodeSignature reported for the signed 65.7.0 binaries.
const signed = {
  status: 'Valid',
  type: 'Authenticode',
  message: 'Signature verified.',
  signer: 'CN="Vercel, Inc.", O="Vercel, Inc.", L=Covina, S=California, C=US',
  timestamped: true,
};

describe('assertVercelSignature', () => {
  it('accepts a valid, timestamped Authenticode signature from Vercel, Inc.', () => {
    expect(() => assertVercelSignature(signed, 'vercel.exe')).not.toThrow();
  });

  it('rejects an unsigned binary', () => {
    expect(() =>
      assertVercelSignature(
        {
          status: 'NotSigned',
          type: 'None',
          message: 'The file is not digitally signed.',
          signer: null,
          timestamped: false,
        },
        'vercel.exe'
      )
    ).toThrow(
      'vercel.exe: signature status NotSigned: The file is not digitally signed.'
    );
  });

  it('rejects a signature that does not match the file', () => {
    expect(() =>
      assertVercelSignature({ ...signed, status: 'HashMismatch' }, 'vercel.exe')
    ).toThrow('vercel.exe: signature status HashMismatch');
  });

  it('rejects a non-Authenticode signature', () => {
    expect(() =>
      assertVercelSignature({ ...signed, type: 'Catalog' }, 'vercel.exe')
    ).toThrow('signature type Catalog, expected Authenticode');
  });

  it.each([
    ['another company', 'CN="Evil, Inc.", O="Evil, Inc.", C=US'],
    ['a lookalike name', 'CN="Vercel, Inc. Evil", O="Vercel, Inc.", C=US'],
    ['the name only in another field', 'CN=Someone, OU=O="Vercel, Inc.", C=US'],
  ])('rejects a valid signature from %s', (_, signer) => {
    expect(() =>
      assertVercelSignature({ ...signed, signer }, 'vercel.exe')
    ).toThrow(`vercel.exe: signed by ${signer}, expected Vercel, Inc.`);
  });

  it('rejects a signature without a timestamp', () => {
    expect(() =>
      assertVercelSignature({ ...signed, timestamped: false }, 'vercel.exe')
    ).toThrow('vercel.exe: signature has no timestamp');
  });
});
