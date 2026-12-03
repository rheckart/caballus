import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema.ts',
  out: './src/db/sqlite-migrations',
  // SQLite migrations run out-of-band per `<orgId>.db` via `src/db/migrate.ts`
  // (`npm run db:migrate`), never during request handling (ADR 0007, ADR 0033).
  verbose: true,
  strict: true,
})
