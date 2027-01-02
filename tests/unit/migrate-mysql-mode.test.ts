// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { isProductionPreflightTarget } from '../../scripts/production-release-preflight';

const target = 'mysql://fixture:fixture@onetone-db:3306/onetone_db';

/** Every case stops before a connection is opened. */
function migrate(args: string[], env: Record<string, string>) {
  const result = spawnSync('node_modules/.bin/tsx', ['scripts/migrate-mysql.ts', ...args], {
    encoding: 'utf8', env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', DATABASE_URL: target, ...env },
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  return result.stderr.trim();
}

describe('migration modes', () => {
  it.each([
    [[], 'production'],
    [['--production'], 'staging'],
    [['--legacy-production-baseline'], 'staging'],
    [['--staging'], 'production'],
    [['--legacy-staging-baseline'], 'production'],
    [['--legacy-clone-baseline'], 'production'],
    [['--legacy-production-clone'], 'production'],
    [['--production', '--legacy-production-baseline'], 'production'],
  ])('refuses %j with APP_ENV=%s', (args, appEnv) => {
    expect(migrate(args, { APP_ENV: appEnv, PRODUCTION_MIGRATION_DB_IP: '192.0.2.1' })).toBe('Unapproved migration mode');
  }, 30000);

  it.each(['--production', '--legacy-production-baseline'])('%s needs a pinned address and the exact target', mode => {
    const env = { APP_ENV: 'production' };
    expect(migrate([mode], env)).toBe('Unexpected production migration target');
    expect(migrate([mode], { ...env, STAGING_MIGRATION_DB_IP: '192.0.2.1' })).toBe('Unexpected production migration target');
    expect(migrate([mode], { ...env, PRODUCTION_MIGRATION_DB_IP: '192.0.2.1', DATABASE_URL: 'mysql://fixture@127.0.0.1:3306/onetone_db' }))
      .toBe('Unexpected production migration target');
  }, 30000);

  it('keeps the production preflight on its read-only account', () => {
    const url = 'mysql://onetone_release_readonly:fixture@onetone-db:3306/onetone_db';
    expect(isProductionPreflightTarget(url, 'production', '192.0.2.1')).toBe(true);
    expect(isProductionPreflightTarget(target, 'production', '192.0.2.1')).toBe(false);
  });
});
