import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Client, Pool, PoolClient } from "pg";
import * as schema from "./schema.ts";

export * from "./schema.ts";
export { schema };

export type Db = NodePgDatabase<typeof schema>;

export function createDb(client: Client | Pool | PoolClient): Db {
  return drizzle(client, { schema });
}
