import 'dotenv/config';
import { migrateToLatest } from './migrate-runner';


async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set.');
    process.exit(1);
  }
  const applied = await migrateToLatest(url);
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
