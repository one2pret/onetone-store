import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import * as schema from '@/lib/db/schema';

export const TEST_DATABASE_URL = process.env.SANDBOX_BOOKING_TEST_DATABASE_URL;

function connect(pool: mysql.Pool) {
  return drizzle(pool, { schema, mode: 'default' });
}
export type TestDb = ReturnType<typeof connect>;

/** Fresh local database built from the current schema; dropped by close(). */
export async function createDisposableDatabase(prefix: string) {
  const parsed = new URL(TEST_DATABASE_URL!);
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || parsed.pathname !== '/sbx_booking_test') {
    throw new Error('Dedicated local sbx_booking_test required');
  }
  const database = `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const options = {
    host: parsed.hostname, port: Number(parsed.port || 3306), timezone: 'Z',
    user: decodeURIComponent(parsed.username), password: decodeURIComponent(parsed.password),
  };
  const admin = await mysql.createConnection(options);
  await admin.query('CREATE DATABASE ??', [database]);
  await admin.changeUser({ database });
  const { generateMySQLDrizzleJson, generateMySQLMigration } =
    createRequire(import.meta.url)('drizzle-kit/api') as typeof import('drizzle-kit/api');
  const statements = await generateMySQLMigration(
    await generateMySQLDrizzleJson({}), await generateMySQLDrizzleJson(schema));
  for (const statement of statements) await admin.query(statement);
  const pool = mysql.createPool({ ...options, database, connectionLimit: 8 });
  return {
    db: connect(pool),
    async close() {
      await pool.end();
      await admin.query('DROP DATABASE ??', [database]);
      await admin.end();
    },
  };
}
