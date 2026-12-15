import { mergeConfig } from 'vite';
import rootConfig from '../../vitest.config.mts';

export default mergeConfig(rootConfig, {
  // `pnpm build` writes each module's `.js` next to its `.ts`. Test the
  // source, so `vi.mock` applies to the modules the source imports.
  resolve: {
    extensions: ['.ts', '.mts', '.mjs', '.js', '.json'],
  },
});
