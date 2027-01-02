import { createHash } from 'node:crypto';
import { readMigrationFiles, type MigrationMeta } from 'drizzle-orm/migrator';
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import {
  assertLegacyBaselineTarget, assertLegacySchema, hasProductionHistory, matchLegacyBaseline, type LegacyBaselineTarget,
} from './mysql-legacy-baseline';

export const migrationsFolder = 'lib/db/migrations';

export function verifiedMigrationPrefix(
  journal: ReadonlyArray<{ hash: string; created_at: number | string | null }>,
  migrations: readonly MigrationMeta[],
): number {
  if (journal.length > migrations.length || journal.some((row, index) =>
    row.hash !== migrations[index].hash || Number(row.created_at) !== migrations[index].folderMillis)) {
    throw new Error('Migration journal is not a verified prefix of the repository history');
  }
  return journal.length;
}

const checkpointTable = `CREATE TABLE IF NOT EXISTS __onetone_migration_in_progress (
  id TINYINT PRIMARY KEY, migration_hash CHAR(64) NOT NULL, migration_timestamp BIGINT NOT NULL
) ENGINE=InnoDB`;

const LOCK_WAIT_SECONDS = 5;
const LOCK_ATTEMPTS = 12;
const LOCK_PAUSE_MS = 2000;

function isLockTimeout(error: unknown) {
  return (error as { code?: string } | null)?.code === 'ER_LOCK_WAIT_TIMEOUT';
}

/**
 * A DDL statement that waits for a table lock also blocks every later query on
 * that table. Give up quickly, let the application through, then try again.
 * A statement that timed out on the lock changed nothing, and the 0020 batches
 * check what exists before altering, so repeating them is safe.
 */
async function runMigrationStatement(connection: Connection, statement: string, attempts: number) {
  for (let attempt = 1; ; attempt++) {
    try {
      await connection.query(statement);
      return;
    } catch (error) {
      if (!isLockTimeout(error) || attempt >= attempts) throw error;
      await new Promise(resolve => setTimeout(resolve, LOCK_PAUSE_MS));
    }
  }
}

/** This connection accepts batches only from immutable repository migration files.
 * Application queries and operator-provided SQL never use it.
 */
export async function applyMysqlMigrations(
  databaseUrl: string,
  migrations = readMigrationFiles({ migrationsFolder }),
  legacyTarget?: LegacyBaselineTarget,
  approvedAddress?: string,
  lockAttempts = LOCK_ATTEMPTS,
) {
  const parsed = new URL(databaseUrl);
  if (parsed.protocol !== 'mysql:' || parsed.pathname.length < 2) {
    throw new Error('A MySQL database is required');
  }
  if (legacyTarget) assertLegacyBaselineTarget(parsed, legacyTarget);
  const connection = await mysql.createConnection({ uri: databaseUrl, host: approvedAddress, multipleStatements: true });
  try {
    const [db] = await connection.query<RowDataPacket[]>('SELECT DATABASE() AS name');
    const lockName = 'onetone_migrate:' + createHash('sha256').update(db[0].name).digest('hex').slice(0, 40);
    const [lock] = await connection.execute<RowDataPacket[]>('SELECT GET_LOCK(?, 0) AS acquired', [lockName]);
    if (lock[0].acquired !== 1) throw new Error('Another migration is already running');

    const [existingTables] = await connection.query<RowDataPacket[]>(`SELECT TABLE_NAME AS name
      FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`);
    const hasJournal = existingTables.some(table => table.name === '__drizzle_migrations');
    const hasCheckpoint = existingTables.some(table => table.name === '__onetone_migration_in_progress');
    // A production history may predate the checkpoint table.
    const createCheckpoint = Boolean(legacyTarget && hasProductionHistory(legacyTarget) && hasJournal && !hasCheckpoint);
    if (legacyTarget && (!hasJournal || (!hasCheckpoint && !createCheckpoint))) {
      throw new Error('Legacy migration requires existing journal and checkpoint tables');
    }
    const hasApplicationTables = existingTables.some(table =>
      !['__drizzle_migrations', '__onetone_migration_in_progress'].includes(table.name));
    if (!hasJournal && hasApplicationTables) {
      throw new Error('Non-empty database has no migration journal; verify its baseline before migrating');
    }

    if (!legacyTarget) {
      await connection.query(`CREATE TABLE IF NOT EXISTS __drizzle_migrations (
        id SERIAL PRIMARY KEY, hash TEXT NOT NULL, created_at BIGINT
      ) ENGINE=InnoDB`);
      await connection.query(checkpointTable);
    }
    const [tables] = await connection.query<RowDataPacket[]>(`SELECT ENGINE AS engine
      FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME IN ('__drizzle_migrations', '__onetone_migration_in_progress')`);
    if (tables.length !== (createCheckpoint ? 1 : 2) || tables.some(table => table.engine !== 'InnoDB')) {
      throw new Error('Migration metadata tables must use InnoDB');
    }

    const [unfinished] = createCheckpoint ? [[]] :
      await connection.query<RowDataPacket[]>('SELECT migration_timestamp FROM __onetone_migration_in_progress');
    if (unfinished.length !== 0) {
      throw new Error(`Interrupted migration at ${unfinished[0].migration_timestamp}; restore verified backup before retrying`);
    }
    const [journal] = await connection.query<(RowDataPacket & {
      hash: string; created_at: number | string | null;
    })[]>('SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at, id');
    const previous = legacyTarget ? matchLegacyBaseline(journal, migrations, legacyTarget) : verifiedMigrationPrefix(journal, migrations);
    if (legacyTarget) await assertLegacySchema(connection, previous);
    // First write for this target: history and schema have been verified above.
    if (createCheckpoint) await connection.query(checkpointTable);
    if (previous === 0 && hasApplicationTables) {
      throw new Error('Non-empty database has an empty migration journal; verify its baseline before migrating');
    }

    await connection.query(`SET SESSION lock_wait_timeout = ${LOCK_WAIT_SECONDS}`);
    for (const [index, migration] of migrations.slice(previous).entries()) {
      await connection.execute(`INSERT INTO __onetone_migration_in_progress
        (id, migration_hash, migration_timestamp) VALUES (1, ?, ?)`, [migration.hash, migration.folderMillis]);
      let schemaUntouched = true;
      try {
        for (const statement of migration.sql) {
          if (!statement.trim()) continue;
          // A batch of several statements may stop after its first one.
          if (/;\s*\S/.test(statement)) schemaUntouched = false;
          await runMigrationStatement(connection, statement, lockAttempts);
          schemaUntouched = false;
        }
        if (legacyTarget) await assertLegacySchema(connection, previous + index + 1);
        // The checkpoint survives MySQL DDL implicit commits. Journal and
        // checkpoint cleanup are finalized together once all SQL succeeds.
        await connection.beginTransaction();
        await connection.execute('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)',
          [migration.hash, migration.folderMillis]);
        await connection.execute('DELETE FROM __onetone_migration_in_progress WHERE id = 1');
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        if (schemaUntouched && isLockTimeout(error)) {
          await connection.execute('DELETE FROM __onetone_migration_in_progress WHERE id = 1');
          throw new Error(`Migration ${migration.folderMillis} could not get a table lock; nothing changed, safe to retry`, { cause: error });
        }
        throw new Error(`Migration ${migration.folderMillis} failed; checkpoint retained`, { cause: error });
      }
    }
    return { previous, applied: migrations.length - previous };
  } finally {
    // Closing this dedicated session also releases its advisory lock.
    await connection.end();
  }
}
