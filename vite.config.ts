import { defineConfig } from 'vitest/config';
export default defineConfig({
  base: './',
  test: { testTimeout: 120000, hookTimeout: 120000 },
});
