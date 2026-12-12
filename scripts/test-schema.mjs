// Valida supabase/schema.sql contra un PostgreSQL real en memoria (PGlite):
// aplica el DDL completo, siembra lo mínimo y hace consultas típicas.
// Uso: node scripts/test-schema.mjs
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import bcrypt from "bcryptjs";

const sql = readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8");
const db = new PGlite();
await db.exec(sql);
console.log("schema.sql aplicado OK");

await db.query(
  "INSERT INTO stores (id, name) VALUES ('store-main','Fabamarket') ON CONFLICT DO NOTHING",
);
await db.query(
  "INSERT INTO units (id, code, name, is_weight) VALUES ('unit-unidad','UNIDAD','Unidad',0) ON CONFLICT DO NOTHING",
);
const hash = await bcrypt.hash("admin123", 10);
await db.query(
  "INSERT INTO users (id, username, full_name, password_hash, must_change_password) VALUES ('user-admin','admin','Administrador',$1,1)",
  [hash],
);
await db.query(
  "INSERT INTO settings (key, value) VALUES ('company.name','Fabamarket') ON CONFLICT DO NOTHING",
);
const check = await db.query(
  "SELECT (SELECT COUNT(*) FROM stores) AS stores, (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM settings) AS settings_count",
);
console.log("conteos:", check.rows[0]);

const tables = await db.query(
  "SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = 'public'",
);
console.log("tablas publicas:", tables.rows[0].count);
await db.close();
console.log("OK schema valido en PostgreSQL real (PGlite).");
