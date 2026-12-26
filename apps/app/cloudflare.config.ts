import { bindings, defineConfig, triggers } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
  worker: {
    name: "kindred-coach",
    compatibilityDate: "2026-11-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/worker/index.ts",
    workersDev: false,
    previewUrls: false,
    placement: {
      mode: "targeted",
      region: "aws:ca-central-1",
    },
    observability: {
      enabled: true,
    },
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*", "/auth/*"],
    },
    triggers: [
      triggers.scheduled({
        schedule: "*/5 * * * *",
      }),
      triggers.scheduled({
        schedule: "17 * * * *",
      }),
    ],
    env: {
      APP_BASE_URL: bindings.text("https://app.kindred-asterling-ai-coaching.com"),
      AUTH0_DOMAIN: bindings.text("kindred-coach-v2.ca.auth0.com"),
      AUTH0_CLIENT_ID: bindings.text("X0b0lkKAUCuBlb8o9P6KJj1oQEQZ3mjR"),
      EMAIL_FROM: bindings.text("reminders@mail.kindred-asterling-ai-coaching.com"),
      POSTAL_ADDRESS: bindings.text("Unit 202-10249 119 St NW, Edmonton Alberta, T5K 1Z3"),
      SMS_FROM: bindings.text("replace-me"),
      TELNYX_PUBLIC_KEY: bindings.text("replace-me"),
      AUTH0_CLIENT_SECRET: bindings.secret(),
      SESSION_SECRET: bindings.secret(),
      ANTHROPIC_API_KEY: bindings.secret(),
      HYPERDRIVE: bindings.hyperdrive({
        id: "488427ffe7e945d3accfd735dd07611e",
        dev: {
          connectionString: "postgres://kindred:kindred@localhost:5432/kindred",
        },
      }),
      EMAIL: bindings.sendEmail({}),
      VERSION: bindings.versionMetadata(),
    },
  },
});
