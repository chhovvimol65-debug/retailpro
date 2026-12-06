import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, '../..'),
    },
  },
  test: {
    environment: 'node',
    include: ['supabase/tests/**/*.test.ts', 'tests/db/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 45_000,
    hookTimeout: 45_000,
    globals: false,
  },
});
