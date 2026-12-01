import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;

export interface DatabaseConnection {
  db: Database;
  close: () => Promise<void>;
}

export function createDatabaseConnection(
  connectionString = process.env.DATABASE_URL,
): DatabaseConnection {
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to connect to PostgreSQL.');
  }

  const config: PoolConfig = { connectionString };
  const ca = process.env.SUPABASE_CA_CERT;

  if (ca) {
    const url = new URL(connectionString);
    // node-postgres URL SSL options would replace the explicit CA configuration.
    for (const parameter of [
      'ssl',
      'sslmode',
      'sslcert',
      'sslkey',
      'sslrootcert',
      'sslnegotiation',
      'uselibpqcompat',
    ]) {
      url.searchParams.delete(parameter);
    }
    config.connectionString = url.toString();
    config.ssl = { ca, rejectUnauthorized: true };
  }

  const pool = new Pool(config);

  return {
    db: drizzle(pool, { schema }),
    close: () => pool.end(),
  };
}
