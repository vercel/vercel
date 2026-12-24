// The global config and cache paths for the vercel launcher (src/launcher.js),
// which loads this as dist-launcher/launcher-paths.js. It's bundled with
// @vercel/cli-config's paths and the xdg-app-paths version it pins (5.1.0, the
// same as this package's), so the launcher finds the same directories as the
// JS CLI and the native binary, and the vercel package needs no
// @vercel/cli-config (and its zod) at runtime.
export {
  getCachePath,
  getConfigFilePath,
  getGlobalPathConfig,
  readGlobalConfigFlag,
} from '@vercel/cli-config/paths';
