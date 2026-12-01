import { Client, type Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDatabaseConnection,
  type Database,
  type DatabaseConnection,
} from './client.js';

const localUrl = 'postgres://user:password@localhost:5432/reviewlens_test';
const poolerUrl =
  'postgres://postgres.project:p%40ss%2Fword@pooler.example.com:6543/postgres';
const ca = '-----BEGIN CERTIFICATE-----\ntest-ca\n-----END CERTIFICATE-----';
const connections: DatabaseConnection[] = [];

function createPool(connectionString?: string) {
  const connection = createDatabaseConnection(connectionString);
  connections.push(connection);
  return (connection.db as Database & { $client: Pool }).$client;
}

beforeEach(() => {
  vi.stubEnv('DATABASE_URL', localUrl);
  vi.stubEnv('SUPABASE_CA_CERT', undefined);
  vi.stubEnv('PGSSLMODE', undefined);
  vi.stubEnv('PGSSLNEGOTIATION', undefined);
});

afterEach(async () => {
  await Promise.all(
    connections.splice(0).map((connection) => connection.close()),
  );
  vi.unstubAllEnvs();
});

describe('database TLS configuration', () => {
  it.each([undefined, ''])('preserves local behavior with CA %s', (value) => {
    vi.stubEnv('SUPABASE_CA_CERT', value);
    const pool = createPool();

    expect(pool.options.connectionString).toBe(localUrl);
    expect(pool.options.ssl).toBeUndefined();
    expect(new Client(pool.options).ssl).toBe(false);
  });

  it('preserves connection-string SSL settings when the CA is absent', () => {
    const connectionString = `${localUrl}?ssl=true&application_name=local`;
    const pool = createPool(connectionString);

    expect(pool.options.connectionString).toBe(connectionString);
    expect(pool.options.ssl).toBeUndefined();
    expect(new Client(pool.options).ssl).toBe(true);
  });

  it.each([
    '',
    'sslmode=require',
    'sslmode=disable',
    'sslmode=no-verify',
    'ssl=true',
    'ssl=0',
    'ssl=no-verify',
    'sslcert=/nonexistent/client.crt',
    'sslkey=/nonexistent/client.key',
    'sslrootcert=/nonexistent/root.crt',
    'sslnegotiation=direct',
    'sslmode=require&uselibpqcompat=true',
    'sslmode=require&sslmode=disable&ssl=0&sslrootcert=/nonexistent/root.crt',
  ])('keeps verified CA configuration despite URL options: %s', (options) => {
    vi.stubEnv('SUPABASE_CA_CERT', ca);
    const pool = createPool(
      `${poolerUrl}?application_name=reviewlens&${options}`,
    );
    // Exercise pg's actual URL parsing, which happens when the pool creates a client.
    const client = new Client(pool.options);

    expect(client.ssl).toEqual({ ca, rejectUnauthorized: true });
    expect(client.host).toBe('pooler.example.com');
    expect(client.port).toBe(6543);
    expect(client.user).toBe('postgres.project');
    expect(client.password).toBe('p@ss/word');
    expect(client.database).toBe('postgres');
    expect(
      new URL(pool.options.connectionString!).searchParams.get(
        'application_name',
      ),
    ).toBe('reviewlens');
  });

  it('still requires a database URL', () => {
    vi.stubEnv('DATABASE_URL', undefined);
    expect(() => createDatabaseConnection()).toThrow(
      'DATABASE_URL is required to connect to PostgreSQL.',
    );
  });
});
