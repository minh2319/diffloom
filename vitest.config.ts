import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: { vscode: fileURLToPath(new URL('./tests/helpers/vscodeStub.ts', import.meta.url)) },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15_000,
    // Git for Windows, for one, comes with settings that change line endings and how pull works
    env: {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: fileURLToPath(new URL('./tests/helpers/empty.gitconfig', import.meta.url)),
    },
  },
});
