import "dotenv/config";
import { defineConfig, env } from "prisma/config";
import { assertMigrateTarget, migrateCommandRequested } from "./scripts/database-target.mjs";

if (migrateCommandRequested()) {
  const problem = assertMigrateTarget(process.env.DATABASE_URL ?? "", process.env);
  if (problem) {
    throw new Error(problem);
  }
}

export default defineConfig({
  schema: "prisma/schema.prisma",

  migrations: {
    path: "prisma/migrations",
  },

  datasource: {
    url: env("DATABASE_URL"),
  },
});
