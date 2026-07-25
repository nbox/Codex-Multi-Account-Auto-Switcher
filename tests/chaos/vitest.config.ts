import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/chaos/**/*.test.ts"],
    testTimeout: 15_000,
    hookTimeout: 15_000,
    mockReset: true,
    restoreMocks: true,
  },
});
