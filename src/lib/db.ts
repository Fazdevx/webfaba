import pg from "pg";
import { randomUUID } from "node:crypto";

// BIGINT (int8) llega como string por defecto: lo pasamos a number
// (los montos/cantidades del negocio entran en el rango seguro de JS).
pg.types.setTypeParser(20, (value) => Number.parseInt(value, 10));
// DATE (1082) como texto 'YYYY-MM-DD' tal cual viene de Postgres.
pg.types.setTypeParser(1082, (value) => value);

export type Queryable = pg.Pool | pg.PoolClient;

let pool: pg.Pool | null = null;

export function getPool(): pg.Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        "Falta DATABASE_URL. Configúrala en .env.local (ver docs/SUPABASE_SETUP.md).",
      );
    }
    const timezone = process.env.APP_TIMEZONE || "America/Lima";
    pool = new pg.Pool({
      connectionString,
      max: 10,
      options: `-c timezone=${timezone.replace(/'/g, "")}`,
    } as pg.PoolConfig);
  }
  return pool;
}

export async function query<T = any>(
  q: Queryable,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const result = await q.query(sql, params as any[]);
  return result.rows as T[];
}

export async function queryOne<T = any>(
  q: Queryable,
  sql: string,
  params: unknown[] = [],
): Promise<T | null> {
  const rows = await query<T>(q, sql, params);
  return rows[0] ?? null;
}

export async function withTx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function newId(): string {
  return randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

export async function getSetting(q: Queryable, key: string): Promise<string> {
  const row = await queryOne<{ value: string }>(
    q,
    "SELECT value FROM settings WHERE key = $1",
    [key],
  );
  return row?.value ?? "";
}

export async function setSetting(q: Queryable, key: string, value: string): Promise<void> {
  await q.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, value],
  );
}

export async function defaultWarehouseId(q: Queryable): Promise<string> {
  const row = await queryOne<{ id: string }>(
    q,
    "SELECT id FROM warehouses WHERE is_default = 1 ORDER BY created_at LIMIT 1",
  );
  return row?.id ?? "wh-main";
}

export async function defaultStoreId(q: Queryable): Promise<string> {
  const row = await queryOne<{ id: string }>(
    q,
    "SELECT id FROM stores ORDER BY created_at LIMIT 1",
  );
  return row?.id ?? "store-main";
}

export async function audit(
  q: Queryable,
  userId: string | null,
  action: string,
  entity: string,
  entityId: string | null,
  after: unknown,
): Promise<void> {
  await q.query(
    "INSERT INTO audit_log (id, user_id, action, entity, entity_id, after_json, created_at) VALUES ($1,$2,$3,$4,$5,$6, now())",
    [
      newId(),
      userId,
      action,
      entity,
      entityId,
      typeof after === "string" ? after : JSON.stringify(after ?? {}),
    ],
  );
}

/** hoy en la zona horaria configurada (America/Lima por defecto). */
export function todayLocal(): string {
  const tz = process.env.APP_TIMEZONE || "America/Lima";
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
}

export function dateDaysAgo(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000);
  return d.toISOString().slice(0, 10);
}
