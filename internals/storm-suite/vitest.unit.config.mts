import { defineConfig } from 'vitest/config';

// Unit tests: no Testserver, no sandboxes.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    retry: 0,
  },
});
