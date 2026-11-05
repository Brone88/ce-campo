/**
 * Import this FIRST in every domain test. The domain (and src/metering) use the `db` singleton, which reads
 * DATABASE_URL at import time: point it at TEST_DATABASE_URL before anything imports src/config/env.ts.
 */
export const testDbUrl = process.env.TEST_DATABASE_URL;
if (testDbUrl) process.env.DATABASE_URL = testDbUrl;
