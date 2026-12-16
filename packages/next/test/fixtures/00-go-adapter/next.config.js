module.exports = {
  basePath: '/adapter-base',
  experimental: {
    goRoutes: true,
    turbopackFileSystemCacheForBuild: true,
  },
  async headers() {
    return [
      {
        source: '/native/:path*',
        headers: [{ key: 'x-from-config', value: 'yes' }],
      },
    ];
  },
};
