import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/*/test/**/*.test.{ts,tsx}", "packages/*/test/**/*.test.ts"],
    globalSetup: ["./test/global-setup.ts"],
    // The machine that runs the tests in CI keeps UTC, where a date worked out from the
    // local clock and one worked out in UTC are always the same, and where the clocks
    // never change. The people who use the app live where neither is true.
    env: { TZ: "America/Toronto" },
    // Tests share one database, so files run one at a time.
    fileParallelism: false,
  },
});
