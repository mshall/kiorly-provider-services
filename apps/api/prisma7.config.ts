import 'dotenv/config';
import { defineConfig } from '@prisma/prisma7/config';

// Prisma 7 CLI configuration (run with `prisma7`, package @prisma/prisma7, R3 CLI rename): the connection URL lives here, not in schema.prisma. `prisma7 generate` never connects, so a placeholder keeps CI generate steps working without a database.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5433/kiorly_provider?schema=public' },
});
