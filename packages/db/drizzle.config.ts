import { defineConfig } from "drizzle-kit";

// Only `drizzle-kit generate` is used, which reads the schema and writes SQL files.
// It never connects to a database, so no credentials belong here.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
});
