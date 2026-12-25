import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  root: repositoryRoot,
  test: {
    environment: 'node',
    include: ['convex-tests/golden/**/*.golden.test.ts'],
    server: { deps: { inline: ['convex-test'] } },
    restoreMocks: true,
    silent: 'passed-only',
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
