import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    onConsoleLog(log) {
      if (log.includes('SQL TRACE #')) return false;
    },
  },
});
