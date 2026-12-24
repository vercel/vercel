import { spawnSync } from 'node:child_process';

// Windows binaries ship only with a valid, timestamped Authenticode signature
// from Vercel, Inc. Matches the Verify signatures step in
// .github/workflows/candidate-binaries.yml.
const signerParts = [
  /(^|, )CN="Vercel, Inc\."(,|$)/,
  /(^|, )O="Vercel, Inc\."(,|$)/,
];

/**
 * Throws unless `sig` (from readAuthenticodeSignature) is a valid, timestamped
 * Authenticode signature from Vercel, Inc.
 * @param {{ status: string, type: string, message?: string, signer?: string | null, timestamped: boolean }} sig
 * @param {string} label
 */
export function assertVercelSignature(sig, label) {
  if (sig.status !== 'Valid') {
    throw new Error(
      `${label}: signature status ${sig.status}${sig.message ? `: ${sig.message}` : ''}`
    );
  }
  if (sig.type !== 'Authenticode') {
    throw new Error(
      `${label}: signature type ${sig.type}, expected Authenticode`
    );
  }
  const signer = sig.signer ?? '';
  if (!signerParts.every(part => part.test(signer))) {
    throw new Error(
      `${label}: signed by ${signer || 'nobody'}, expected Vercel, Inc.`
    );
  }
  if (!sig.timestamped) {
    throw new Error(`${label}: signature has no timestamp`);
  }
}

/**
 * Reads a file's Authenticode signature with Windows PowerShell. Windows only.
 * @param {string} file
 */
export function readAuthenticodeSignature(file) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$sig = Get-AuthenticodeSignature -LiteralPath $env:AUTHENTICODE_FILE',
    '[pscustomobject]@{ status = [string]$sig.Status; type = [string]$sig.SignatureType; message = $sig.StatusMessage; signer = $sig.SignerCertificate.Subject; timestamped = [bool]$sig.TimeStamperCertificate } | ConvertTo-Json -Compress',
  ].join('; ');
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      encoding: 'utf8',
      // The path goes through the environment, so it needs no quoting.
      env: { ...process.env, AUTHENTICODE_FILE: file },
      timeout: 60_000,
      windowsHide: true,
    }
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `Get-AuthenticodeSignature failed for ${file} (exit ${result.status}): ${result.stderr}`
    );
  }
  return JSON.parse(result.stdout.trim());
}
