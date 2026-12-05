import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  root: repositoryRoot,
  test: {
    environment: 'edge-runtime',
    include: ['convex-tests/chaos/**/*.chaos.integration.test.ts'],
    setupFiles: ['convex-tests/chaos/setup.ts'],
    server: { deps: { inline: ['convex-test'] } },
    restoreMocks: true,
    silent: 'passed-only',
    testTimeout: 600_000,
    hookTimeout: 60_000,
  },
});
