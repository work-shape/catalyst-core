import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  out: "./packages/postgres-store/migrations",
  // Numbered migrations stay as committed; a new one takes its UTC creation time, so two branches
  // no longer generate the same name.
  migrations: { prefix: "timestamp" },
  schema: [
    "./packages/postgres-store/src/schema.ts",
    "./packages/auth/src/standalone-auth-schema.ts"
  ],
  strict: true,
  verbose: true
});
