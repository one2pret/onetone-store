import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { applyMysqlMigrations } from './mysql-migrations';
import { verifyMysqlRuntimeSchema } from './mysql-schema-parity';
import type { LegacyBaselineTarget } from './mysql-legacy-baseline';
import { isProductionDatabaseUrl, isStagingDatabaseUrl } from './staging-preflight-target';

const legacyTargets: Record<string, LegacyBaselineTarget | undefined> = {
  '--legacy-staging-baseline': 'staging', '--legacy-production-baseline': 'production',
  '--legacy-clone-baseline': 'clone', '--legacy-production-clone': 'production-clone',
};

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const args = process.argv.slice(2);
  const appEnv = process.env.APP_ENV;
  const mode = args[0];
  const staging = ['--staging', '--legacy-staging-baseline'].includes(mode) && appEnv === 'staging';
  const production = ['--production', '--legacy-production-baseline'].includes(mode) && appEnv === 'production';
  const clone = ['--legacy-clone-baseline', '--legacy-production-clone'].includes(mode) && appEnv !== 'production';
  // A production run must name its mode, so the image default can never migrate it.
  const unnamed = args.length === 0 && appEnv !== 'production';
  if (!unnamed && (args.length !== 1 || !(staging || production || clone))) throw new Error('Unapproved migration mode');
  const legacyTarget = legacyTargets[mode];
  let approvedAddress: string | undefined;
  if (staging || production) {
    const ip = production ? process.env.PRODUCTION_MIGRATION_DB_IP : process.env.STAGING_MIGRATION_DB_IP;
    const expectedUrl = production ? isProductionDatabaseUrl(url) : isStagingDatabaseUrl(url);
    if (!ip || isIP(ip) !== 4 || !expectedUrl) throw new Error(`Unexpected ${appEnv} migration target`);
    const addresses = await lookup('onetone-db', { all: true });
    if (addresses.length !== 1 || addresses[0].address !== ip) throw new Error(`Unexpected ${appEnv} migration address`);
    approvedAddress = ip;
  }
  console.info('mysql_migrations', await applyMysqlMigrations(url, undefined, legacyTarget, approvedAddress));
  const schema = await verifyMysqlRuntimeSchema(url, approvedAddress);
  console.info(JSON.stringify(schema));
  if (schema.status !== 'PASS') process.exitCode = 1;
}

void main().catch(error => {
  // The cause is limited to static migration SQL metadata. Do not print the
  // connection object, URL or driver stack on deployment consoles.
  console.error(error instanceof Error ? error.message : 'MySQL migration failed');
  if (error instanceof Error && error.cause && typeof error.cause === 'object' && 'code' in error.cause) {
    console.error('mysql_migration_error', { code: error.cause.code });
  }
  process.exitCode = 1;
});
