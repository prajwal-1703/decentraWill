import { execSync } from 'child_process';

/**
 * Recreates the test database schema from the migrations before every jest run,
 * so each run starts empty and runs never depend on one another.
 * It only ever targets the dedicated test database.
 */
export default async function globalSetup() {
  const url = process.env.TEST_DATABASE_URL || 'postgresql://decentrawill:decentrawill_secure_pass@localhost:5434/decentrawill_test?schema=public';
  if (!/_test\b/.test(new URL(url).pathname)) throw new Error(`Refusing to reset a database whose name does not end in _test: ${new URL(url).pathname}`);
  execSync('npx prisma migrate reset --force --skip-seed --skip-generate', { env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
}
