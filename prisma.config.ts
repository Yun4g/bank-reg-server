/// <reference types="node" />
// This file sits outside tsconfig.json's "include" (src/**), so the editor
// checks it as a loose file without Node types; the line above adds them.
import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL },
});
