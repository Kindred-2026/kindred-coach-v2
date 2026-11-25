// Values the global test setup hands to every test file through vitest's `inject`.
import "vitest";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}
