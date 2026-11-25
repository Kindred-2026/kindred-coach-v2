// Test support only. Nothing in the deployed Worker imports this file.
import pg from "pg";
import { runMigrations } from "./migrate.ts";

export const DEFAULT_TEST_DATABASE_URL = "postgres://kindred:kindred@localhost:5432/kindred_test";

/**
 * Drops and recreates the test database, then applies every migration, so tests
 * always run against exactly the schema that production will get.
 *
 * Refuses any database whose name does not end in `_test`, so a mistyped
 * connection string can never wipe real data.
 */
export async function recreateTestDatabase(connectionString: string): Promise<void> {
  const target = new URL(connectionString);
  const name = decodeURIComponent(target.pathname.slice(1));
  if (!/^[a-z0-9_]+_test$/.test(name)) {
    throw new Error(
      `Refusing to run tests against database "${name}": its name must end in _test.`,
    );
  }

  const maintenance = new URL(connectionString);
  maintenance.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: maintenance.href });
  await admin.connect();
  try {
    await admin.query(`drop database if exists "${name}" with (force)`);
    await admin.query(`create database "${name}"`);
  } finally {
    await admin.end();
  }

  await runMigrations(connectionString);
}
