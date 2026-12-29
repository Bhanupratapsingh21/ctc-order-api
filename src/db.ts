import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { SCHEMA } from './schema.js';

export type Row = Record<string, unknown>;
export type Query = <T extends Row = Row>(sql: string, params?: unknown[]) => Promise<T[]>;
export interface Db {
  query: Query;
  /** Runs fn in one transaction: commits if it returns, rolls back if it throws. */
  tx<T>(fn: (q: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// Real PostgreSQL when DATABASE_URL is set.
function postgres(url: string): Db {
  // TLS comes from the URL: add ?sslmode=require for a database reached over the public internet.
  const pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 10_000 });
  pool.on('error', (e) => console.error('idle database client error:', e.message)); // without this a dropped connection kills the process
  return {
    query: async (sql, params) => (await pool.query(sql, params)).rows,
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = await fn(async (sql, params) => (await c.query(sql, params)).rows);
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { c.release(); }
    },
    close: () => pool.end(),
  };
}

// PostgreSQL compiled to WebAssembly: same SQL, no install. For tests (in memory) and local runs (.data/).
async function embedded(dir?: string): Promise<Db> {
  if (dir) mkdirSync(dir, { recursive: true });
  const lite = await PGlite.create(dir);
  return {
    query: async <T extends Row>(sql: string, params?: unknown[]) => (await lite.query<T>(sql, params)).rows,
    tx: (fn) => lite.transaction((t) => fn(async <T extends Row>(sql: string, params?: unknown[]) => (await t.query<T>(sql, params)).rows)) as never,
    close: () => lite.close(),
  };
}

export async function openDb(opts: { url?: string; dir?: string } = {}): Promise<Db> {
  const db = opts.url ? postgres(opts.url) : await embedded(opts.dir);
  for (const stmt of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) await db.query(stmt);
  return db;
}
