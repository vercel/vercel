# @vercel/cli-auth

## 0.4.5

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [9e9c9e6]
  - @vercel/cli-config@0.5.1

## 0.4.4

### Patch Changes

- 529bd07: Create macOS Secure Enclave DPoP keys with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` instead of `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` so commands and local agents continue signing while the screen is locked once the Mac has been unlocked after boot.
- Updated dependencies [60a8a28]
  - @vercel/cli-config@0.5.0

## 0.4.3

### Patch Changes

- fc89105: SSO login now sends the browser back to `http://127.0.0.1` instead of `http://localhost`, so the verification code reaches the CLI's IPv4 listener even when `localhost` resolves to `::1`.

## 0.4.2

### Patch Changes

- Updated dependencies [53e288c]
- Updated dependencies [e0f6b91]
  - @vercel/cli-config@0.4.0

## 0.4.1

### Patch Changes

- Updated dependencies [2998e1c]
  - @vercel/cli-config@0.3.8

## 0.4.0

### Minor Changes

- 77fe7c7: Ship koffi only in the native CLI, so installing `vercel` from npm no longer asks pnpm users to approve koffi's install script. `@vercel/cli-auth` now lists koffi as an optional peer dependency, and uses the security chip on macOS and Windows only when koffi is installed.

### Patch Changes

- Updated dependencies [1942e01]
  - @vercel/cli-config@0.3.7

## 0.3.15

### Patch Changes

- a07e547: Upgrade `zod` to 4.6.7 to pick up a security fix. `@vercel/cli-config` and `@vercel/cli-auth` now accept `^4.6.6` instead of pinning a vulnerable version.
- Updated dependencies [a07e547]
  - @vercel/cli-config@0.3.6

## 0.3.14

### Patch Changes

- dc2c86d: With a DPoP login (`__VERCEL_FF_DPOP=1`), keep its key in the Secure Enclave on macOS and the TPM on Windows, so the saved login can't sign requests on any other device. Other platforms, and devices without a usable chip, keep a software key as before. The key is opened once and reused to sign for up to 30 minutes, instead of being unwrapped or looked up for every request.
- dc2c86d: With a DPoP login on Linux, seal the DPoP key with the machine's TPM 2.0 (through `/dev/tpmrm0`, with no library to install), so a copied login can't sign requests on any other machine. Linux machines without a TPM, and users who aren't allowed to open it, keep a software key as before; a TPM that fails otherwise (for example, one whose owner hierarchy has a password) gives a software key and a warning.
- dc2c86d: Add an opt-in DPoP login behind `__VERCEL_FF_DPOP=1`. Its tokens are bound to a key the CLI holds, and it's saved in `credentials.json` (or its own keyring entry) and used only while the flag is set, leaving `auth.json` and the normal login as they are.
- dc2c86d: With a DPoP login on a Mac or a Windows PC with a TPM, the DPoP key is now a software key saved only sealed by the Secure Enclave or TPM. Each command has the chip unseal it once and signs its proofs in software, instead of having the chip sign every request. When the chip can't be used, login warns that the key is saved as a software key, and telemetry records where a new DPoP login's key is kept.
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
  - @vercel/cli-config@0.3.5

## 0.3.13

### Patch Changes

- Updated dependencies [bcdc735]
  - @vercel/cli-config@0.3.4

## 0.3.12

### Patch Changes

- Updated dependencies [b0e01f5]
  - @vercel/cli-config@0.3.3

## 0.3.11

### Patch Changes

- Updated dependencies [637c7b9]
  - @vercel/cli-config@0.3.2

## 0.3.10

### Patch Changes

- Updated dependencies [85cfdc3]
  - @vercel/cli-config@0.3.1

## 0.3.9

### Patch Changes

- Updated dependencies [c610f14]
  - @vercel/cli-config@0.3.0

## 0.3.8

### Patch Changes

- Updated dependencies [c4c4f3f]
  - @vercel/cli-config@0.2.7

## 0.3.7

### Patch Changes

- Updated dependencies [55e8d1e]
  - @vercel/cli-config@0.2.6

## 0.3.6

### Patch Changes

- Updated dependencies [38a4acd]
  - @vercel/cli-config@0.2.5

## 0.3.5

### Patch Changes

- Updated dependencies [7a3a2ef]
  - @vercel/cli-config@0.2.4

## 0.3.4

### Patch Changes

- 2da7809: Remove redundant and ineffective package tests.

## 0.3.3

### Patch Changes

- Updated dependencies [92dfd87]
  - @vercel/cli-config@0.2.3

## 0.3.2

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.
- Updated dependencies [6d7fbfa]
  - @vercel/cli-config@0.2.2

## 0.3.1

### Patch Changes

- Updated dependencies [6e29745]
  - @vercel/cli-config@0.2.1

## 0.3.0

### Minor Changes

- fddeb55: Add configurable credentials storage handling across the CLI auth stack. Storage of credentials can be configured by the new `credStorage` key in global `config.json` or the new `VERCEL_TOKEN_STORAGE` environment variable. The environment variable takes precedence over the configuration key. Accepted values are `file` (store credentials in `auth.json`), `keyring` (store credentials in system keyring, e.g macOS Keychain or Secrets Service on Linux), and `auto` (try storing in keyring if available, fall back to `file` if keyring is not available).

  `@vercel/oidc` supports keyring-stored authentication credentials by delegating the OIDC minting to the CLI executable via `@vercel/cli-exec`.

### Patch Changes

- Updated dependencies [fddeb55]
  - @vercel/cli-config@0.2.0

## 0.2.0

### Minor Changes

- c56f851: Upgrade to TypeScript 5.9

## 0.1.1

### Patch Changes

- bf07448: Revert "auth: Make it possible to store CLI credentials in OS keychain (#16083)"

## 0.1.0

### Minor Changes

- 24686d0: Add configurable auth token storage with keyring-backed persistence and file fallback support.

### Patch Changes

- d36ee35: Ensure root-level build outputs are restored before packaging preview tarballs.
- 56c9f89: add missing prettier dev dependency

## 0.0.1

### Patch Changes

- introduce `@vercel/cli-auth` ([#14103](https://github.com/vercel/vercel/pull/14103))
