// The per-platform npm packages of the mount helper. `vercel drives mount`
// installs the one for its platform, at its own version, on first use.
export const platforms = [
  {
    name: '@vercel/drives-mount-darwin-arm64',
    goos: 'darwin',
    goarch: 'arm64',
    os: 'darwin',
    cpu: 'arm64',
  },
  {
    name: '@vercel/drives-mount-darwin-x64',
    goos: 'darwin',
    goarch: 'amd64',
    os: 'darwin',
    cpu: 'x64',
  },
  {
    name: '@vercel/drives-mount-linux-arm64',
    goos: 'linux',
    goarch: 'arm64',
    os: 'linux',
    cpu: 'arm64',
  },
  {
    name: '@vercel/drives-mount-linux-x64',
    goos: 'linux',
    goarch: 'amd64',
    os: 'linux',
    cpu: 'x64',
  },
];
