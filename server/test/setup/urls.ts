/** URL del database di test. Override con TEST_DATABASE_URL (il nome del db deve contenere "test"). */
export const testDatabaseUrl = () =>
  process.env.TEST_DATABASE_URL || "postgres://cecampo:cecampo@localhost:5432/cecampo_test";
