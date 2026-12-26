import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/setup/tempFolder.mjs', './test/setup/postgresServer.mjs'],
    setupFiles: ['./test/setup/blockCashoutProviders.mjs'],
  },
});
