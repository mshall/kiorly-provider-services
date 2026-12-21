import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Prisma 7: the connection URL lives here, not in schema.prisma. `prisma generate` never connects, so a placeholder keeps CI generate steps working without a database.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5433/kiorly_provider?schema=public' },
});
