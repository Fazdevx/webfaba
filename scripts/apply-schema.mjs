// Aplica supabase/schema.sql completo sobre DATABASE_URL (idempotente).
// Uso: node scripts/apply-schema.mjs   (lee web/.env.local si existe)
import { readFileSync, existsSync } from "node:fs";
import pg from "pg";

function loadEnvLocal() {
  const path = new URL("../.env.local", import.meta.url);
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
    }
  }
}
loadEnvLocal();

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("Falta DATABASE_URL.");
  process.exit(1);
}
const sql = readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8");
const pool = new pg.Pool({ connectionString });
try {
  const client = await pool.connect();
  try {
    await client.query(sql);
    console.log("schema.sql aplicado OK en Supabase.");
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
