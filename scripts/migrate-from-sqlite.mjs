// Migra los datos de la base SQLite actual hacia PostgreSQL (Supabase).
// Uso:
//   $env:DATABASE_URL = "postgresql://..."
//   node scripts/migrate-from-sqlite.mjs "C:\ruta\fabamarket.db"
// Notas:
// - Los hashes Argon2 de usuarios/PIN NO son compatibles con bcrypt:
//   a todos los usuarios migrados se les asigna la contraseña temporal
//   MIGRATED_PASSWORD (defecto: admin123) con must_change_password=1 y
//   el PIN se limpia (cada supervisor debe fijar uno nuevo).
// - Las claves de sesión temporal (session.*, login.*) no se migran.
import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import bcrypt from "bcryptjs";
import { readFileSync, existsSync } from "node:fs";

const envPath = new URL("../.env.local", import.meta.url);
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
    }
  }
}

const sqlitePath = process.argv[2] || process.env.SQLITE_PATH;
const connectionString = process.env.DATABASE_URL;
if (!sqlitePath || !connectionString) {
  console.error("Uso: node scripts/migrate-from-sqlite.mjs <ruta-a-fabamarket.db>  (con DATABASE_URL en el entorno)");
  process.exit(1);
}
const tempPassword = process.env.MIGRATED_PASSWORD || "admin123";
const tempHash = await bcrypt.hash(tempPassword, 10);

const db = new DatabaseSync(sqlitePath, { readOnly: true });
const pool = new pg.Pool({ connectionString });

const TABLES = [
  "stores", "warehouses", "units", "categories", "brands", "suppliers", "customers",
  "roles", "permissions", "role_permissions", "users", "user_roles",
  "products", "product_units", "barcodes", "inventory_movements", "stock_balances",
  "imports", "import_rows", "cash_sessions", "sales", "sale_items", "sale_payments",
  "cash_movements", "audit_log", "purchases", "purchase_items", "purchase_payments",
  "credit_payments", "inventory_snapshots", "inventory_snapshot_items",
  "pos_drafts", "pos_draft_items", "settings", "sunat_documents",
];

const client = await pool.connect();
try {
  await client.query("BEGIN");
  for (const table of TABLES) {
    const pgCols = (
      await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
        [table],
      )
    ).rows.map((row) => row.column_name);
    const hasSeq = pgCols.includes("seq");
    const insertCols = pgCols.filter((col) => col !== "seq");
    let rows;
    try {
      rows = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
    } catch {
      rows = db.prepare(`SELECT * FROM ${table}`).all();
    }
    if (table === "settings") {
      rows = rows.filter(
        (row) => !String(row.key).startsWith("session.") && !String(row.key).startsWith("login."),
      );
    }
    if (rows.length === 0) {
      console.log(`- ${table}: 0 filas`);
      continue;
    }
    // Inserción por lotes (200 filas por sentencia): mucho más rápido
    // contra el pooler remoto que fila por fila.
    const transform = (row) =>
      insertCols.map((col) => {
        if (table === "users" && col === "password_hash") return tempHash;
        if (table === "users" && col === "must_change_password") return 1;
        if (table === "users" && col === "pin_hash") return null;
        return row[col] ?? null;
      });
    const BATCH = 200;
    let inserted = 0;
    for (let start = 0; start < rows.length; start += BATCH) {
      const chunk = rows.slice(start, start + BATCH);
      const flat = chunk.flatMap(transform);
      const groups = chunk
        .map((_, r) => `(${insertCols.map((__, c) => `$${r * insertCols.length + c + 1}`).join(",")})`)
        .join(",");
      const sql = `INSERT INTO ${table} (${insertCols.join(",")}) VALUES ${groups} ON CONFLICT DO NOTHING`;
      const result = await client.query(sql, flat);
      inserted += result.rowCount ?? 0;
    }
    console.log(`- ${table}: ${inserted}/${rows.length} filas`);
    void hasSeq;
  }
  await client.query("COMMIT");
  console.log(
    `Migración lista. Contraseña temporal de TODOS los usuarios: ${tempPassword} (deben cambiarla al ingresar). PINes eliminados: fíjalos de nuevo en Configuración.`,
  );
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  console.error(error);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
  db.close();
}
