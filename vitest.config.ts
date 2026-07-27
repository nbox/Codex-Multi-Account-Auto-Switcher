import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      exclude: ["**/*.d.ts", "**/*.test.{ts,tsx}", "**/dist/**"],
      include: ["apps/**/src/**/*.{ts,tsx}", "packages/**/src/**/*.{ts,tsx}"],
      provider: "v8",
      reporter: ["text", "json-summary", "html"],
      thresholds: {
        branches: 65,
        functions: 68,
        lines: 72,
        statements: 70,
      },
    },
    exclude: ["**/dist/**", "**/node_modules/**", "**/*.spec.ts", "temp/**"],
    include: [
      "apps/**/*.test.{ts,tsx}",
      "packages/**/*.test.{ts,tsx}",
      "tests/**/*.test.ts",
      "tools/**/*.test.ts",
    ],
    mockReset: true,
    restoreMocks: true,
  },
});
