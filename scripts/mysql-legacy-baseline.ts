import type { MigrationMeta } from 'drizzle-orm/migrator';
import type { Connection } from 'mysql2/promise';
import additions from '../lib/db/mysql-0020-schema-additions.json';
import { loadMysqlSchemaContract, missingMysqlSchema, readMysqlSchemaInventory } from './mysql-schema-parity';
import { isProductionDatabaseUrl, isStagingDatabaseUrl } from './staging-preflight-target';

/** `production-clone` rehearses the production history on a disposable restore. */
export type LegacyBaselineTarget = 'staging' | 'clone' | 'production' | 'production-clone';
type JournalRow = { hash: string; created_at: number | string | null };

export function assertLegacyBaselineTarget(url: URL, target: LegacyBaselineTarget) {
  const allowed = target === 'staging' ? isStagingDatabaseUrl(url.href) :
    target === 'production' ? isProductionDatabaseUrl(url.href) :
    url.protocol === 'mysql:' && url.hostname === '127.0.0.1' && Boolean(url.port) &&
    /^\/onetone_rc_clone_[a-z0-9_]+$/.test(url.pathname) && !url.search && !url.hash;
  if (!allowed) throw new Error('Legacy migration requires an approved database target or disposable loopback clone');
}

const baseline = { hash: 'baseline-manual-through-0015', timestamp: 1790704800000 };
const reviewedFiles = [
  { timestamp: 1790816400000, hash: '648068167b39d7deae50b7d253956e7864a54f90245cef108fdd0c04b991a5ab' },
  { timestamp: 1791766800000, hash: '55e97cf3d64826815b06b208d71bfab5ae495cad6cecbc35e46c15254ffce6e4' },
  { timestamp: 1794528000000, hash: '8d7c6f64835ee380a32ee06a67c46a609f9f98936f95cefe62a77f6af37b17f4' },
  { timestamp: 1795071600000, hash: 'a11e6fef202424c5fbf7448dd5e5770c12500feb404567680118609050742c95' },
  { timestamp: 1795305600000, hash: '513227c7445189cb01c2ee905df1e65c83558b66a45d4914ae291d287f020fbf' },
];
export const reviewedLegacyHistory = [baseline, ...reviewedFiles];

export function hasProductionHistory(target: LegacyBaselineTarget) {
  return target === 'production' || target === 'production-clone';
}

/**
 * Number of repository migrations the reviewed journal stands for. Staging was
 * reviewed with 0016-0019 recorded; production may stop after 0017.
 */
export function matchLegacyBaseline(
  journal: readonly JournalRow[],
  migrations: readonly MigrationMeta[],
  target: LegacyBaselineTarget,
) {
  const shortest = hasProductionHistory(target) ? 3 : 5;
  if (migrations.length !== 21 || !reviewedFiles.every((file, index) =>
    file.hash === migrations[index + 16].hash && file.timestamp === migrations[index + 16].folderMillis) ||
    journal.length < shortest || journal.length > reviewedLegacyHistory.length ||
    !journal.every((row, index) => row.hash === reviewedLegacyHistory[index].hash &&
      Number(row.created_at) === reviewedLegacyHistory[index].timestamp)) {
    throw new Error('Journal is not the exact reviewed legacy baseline');
  }
  return journal.length + 15;
}

/** Table or `table.column` that an additive migration creates, by migration position. */
const createdBy: Record<number, readonly string[]> = {
  18: ['sandbox_bookings', 'sandbox_booking_events', 'order_items.unit_weight_grams'],
  19: ['checkout_payment_attempts'],
};

/** `applied` is the number of repository migrations already in the schema. */
export async function assertLegacySchema(connection: Connection, applied: number) {
  const expected = loadMysqlSchemaContract();
  const actual = await readMysqlSchemaInventory(connection);
  const existingColumns = actual.columns.map(signature => JSON.parse(signature)[0] as string);
  const notYetCreated = Object.entries(createdBy)
    .filter(([position]) => Number(position) >= applied).flatMap(([, names]) => names);
  const isPending = (name: string) => notYetCreated.some(item => name === item || name.startsWith(item + '.'));
  // Plain CREATE TABLE / ADD COLUMN would stop halfway on an object that is already there.
  if (existingColumns.some(isPending)) {
    throw new Error('Schema already contains objects of a pending migration');
  }
  for (const kind of Object.keys(expected) as (keyof typeof expected)[]) {
    expected[kind] = expected[kind].filter(signature => !isPending(JSON.parse(signature)[0]));
  }
  if (applied <= 20) {
    const existingNames = new Set(existingColumns);
    const actualColumns = new Set(actual.columns);
    // IF NOT EXISTS does not repair a column that exists with the wrong definition.
    if (additions.columns.some(signature =>
      existingNames.has(JSON.parse(signature)[0]) && !actualColumns.has(signature))) {
      throw new Error('Existing migration 0020 column is incompatible with the reviewed schema');
    }
    for (const kind of Object.keys(expected) as (keyof typeof expected)[]) {
      const pending = new Set(additions[kind]);
      expected[kind] = expected[kind].filter(signature => !pending.has(signature));
    }
  }
  if (Object.values(missingMysqlSchema(actual, expected)).some(items => items.length)) {
    throw new Error(applied > 20 ? 'Migration 0020 failed schema parity' : 'Legacy schema fails the pre-0020 contract');
  }
}
