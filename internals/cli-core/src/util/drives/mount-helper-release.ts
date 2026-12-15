// Written by packages/drives-mount/scripts/stage-packages.mjs when the helper
// packages are staged for publishing. The CLI installs only this version and
// runs a helper only when its SHA-256 matches.
export const MOUNT_HELPER_RELEASE: {
  version: string | null;
  sha256: Record<string, string>;
} = {
  version: '0.1.0',
  sha256: {
    '@vercel/drives-mount-darwin-arm64':
      'c16807f314adfa9cc062468b545ff2df516fc701e411d799bdd0943494203b1f',
    '@vercel/drives-mount-darwin-x64':
      '928ace69f437ee038618cefc02909da69afec38845d0a163ab3a5dcefa3078b8',
    '@vercel/drives-mount-linux-arm64':
      '7ab5d615e0101e46ba9d1f7709741fe2d97acaea9f3a0bb85eed5bccfad432d4',
    '@vercel/drives-mount-linux-x64':
      '258c1a6ee80feab92a82ac0d62f0c63428cb01ae6d3e1ea94f757c85a3b757fe',
  },
};
