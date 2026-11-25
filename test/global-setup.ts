import type { TestProject } from "vitest/node";
import { DEFAULT_TEST_DATABASE_URL, recreateTestDatabase } from "../packages/db/src/testing.ts";

/** Runs once before the whole suite: builds a clean test database from the migrations. */
export default async function setup(project: TestProject): Promise<void> {
  const databaseUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  try {
    await recreateTestDatabase(databaseUrl);
  } catch (err) {
    throw new Error(
      `Could not prepare the test database. Is Postgres running? Start it with: pnpm db:up\n${String(err)}`,
    );
  }
  project.provide("databaseUrl", databaseUrl);
}
