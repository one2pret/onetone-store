export const stagingHost = 'VM-7-242-ubuntu';
export const stagingComposeFile = '/opt/onetone-store/docker-compose.yml';

export function isStagingDatabaseUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'mysql:' && url.hostname === 'onetone-db' &&
      (url.port === '' || url.port === '3306') && url.pathname === '/onetone_db' &&
      url.search === '' && url.hash === '' && url.username.length > 0;
  } catch {
    return false;
  }
}

/**
 * Production uses the same Compose service and schema name as staging, so the
 * URL alone cannot tell them apart. Callers must also require APP_ENV and pin
 * the address of the verified database container.
 */
export const isProductionDatabaseUrl = isStagingDatabaseUrl;
