import { createApp } from "./app.ts";
import { runScheduled } from "./scheduled.ts";

const app = createApp();

// `Env` is generated from wrangler.jsonc by `wrangler types`. Passing it to the app
// fails the type check if a binding the code needs is missing from the config.
export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  scheduled: (controller, env, ctx) => ctx.waitUntil(runScheduled(env, { cron: controller.cron })),
} satisfies ExportedHandler<Env>;
