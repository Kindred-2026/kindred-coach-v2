import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/*/test/**/*.test.{ts,tsx}", "packages/*/test/**/*.test.ts"],
    globalSetup: ["./test/global-setup.ts"],
    // Tests share one database, so files run one at a time.
    fileParallelism: false,
  },
});
