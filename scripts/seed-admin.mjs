// Siembra inicial (idempotente): tienda, almacén, unidades, roles,
// permisos y usuario administrador. Requiere schema.sql ya aplicado.
// Uso: npm run seed   (env: DATABASE_URL, ADMIN_PASSWORD=admin123)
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

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("Falta DATABASE_URL. Mira docs/SUPABASE_SETUP.md");
  process.exit(1);
}
const adminPassword = process.env.ADMIN_PASSWORD || "admin123";
const pool = new pg.Pool({ connectionString });

const units = [
  ["unit-unidad", "UNIDAD", "Unidad", 0],
  ["unit-paquete", "PAQUETE", "Paquete", 0],
  ["unit-caja", "CAJA", "Caja", 0],
  ["unit-docena", "DOCENA", "Docena", 0],
  ["unit-display", "DISPLAY", "Display", 0],
  ["unit-kg", "KG", "Kilogramo", 1],
  ["unit-lt", "LT", "Litro", 1],
  ["unit-servicio", "SERVICIO", "Servicio", 0],
];

const roles = [
  ["role-owner", "OWNER", "Dueño", "Acceso total al sistema"],
  ["role-admin", "ADMIN", "Administrador", "Gestión operativa completa (excepto usuarios)"],
  ["role-cashier", "CASHIER", "Cajero", "Punto de venta y caja"],
];

const permissions = [
  ["perm-sales", "sales.create", "Registrar ventas", "ventas"],
  ["perm-sales-void", "sales.void", "Anular ventas", "ventas"],
  ["perm-inventory", "inventory.manage", "Gestionar inventario", "inventario"],
  ["perm-purchases", "purchases.manage", "Gestionar compras", "compras"],
  ["perm-cash", "cash.manage", "Gestionar caja", "caja"],
  ["perm-users", "users.manage", "Gestionar usuarios", "seguridad"],
  ["perm-reports", "reports.view", "Ver reportes", "reportes"],
  ["perm-settings", "settings.manage", "Configurar sistema", "configuracion"],
];

const rolePermissions = {
  "role-owner": permissions.map((p) => p[1]),
  "role-admin": [
    "sales.create", "sales.void", "inventory.manage", "purchases.manage",
    "cash.manage", "reports.view", "settings.manage",
  ],
  "role-cashier": ["sales.create", "cash.manage"],
};

const settings = [
  ["company.name", "Fabamarket"],
  ["company.legal_name", "Fabamarket"],
  ["company.tax_id", ""],
  ["company.address", ""],
  ["company.phone", ""],
  ["company.email", ""],
  ["company.currency", "PEN"],
  ["tax.igv_bps", "1800"],
  ["ticket.header", "Fabamarket"],
  ["ticket.footer", "¡Gracias por su compra!"],
  ["ticket.width_mm", "80"],
  ["sunat.provider", ""],
  ["sunat.environment", "BETA"],
  ["sunat.ruc", ""],
  ["sunat.series_factura", "F001"],
  ["sunat.series_boleta", "B001"],
  ["sunat.enabled", "0"],
  ["sunat.endpoint", ""],
  ["sunat.token", ""],
  ["yape.qr_image_file", ""],
  ["yape.qr_data_url", ""],
  ["yape.phone", ""],
  ["inventory.cost_method", "WEIGHTED_AVERAGE"],
  ["app.version", "1.0.0"],
];

const client = await pool.connect();
try {
  await client.query("BEGIN");
  await client.query(
    `INSERT INTO stores (id, name, legal_name, currency) VALUES ('store-main','Fabamarket','Fabamarket','PEN')
     ON CONFLICT (id) DO NOTHING`,
  );
  await client.query(
    `INSERT INTO warehouses (id, store_id, name, is_default)
     VALUES ('wh-main','store-main','Almacén principal',1)
     ON CONFLICT (id) DO NOTHING`,
  );
  for (const [id, code, name, isWeight] of units) {
    await client.query(
      "INSERT INTO units (id, code, name, is_weight) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING",
      [id, code, name, isWeight],
    );
  }
  for (const [id, code, name, description] of roles) {
    await client.query(
      "INSERT INTO roles (id, code, name, description) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING",
      [id, code, name, description],
    );
  }
  for (const [id, code, name, module] of permissions) {
    await client.query(
      "INSERT INTO permissions (id, code, name, module) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING",
      [id, code, name, module],
    );
  }
  for (const [roleId, codes] of Object.entries(rolePermissions)) {
    for (const code of codes) {
      await client.query(
        `INSERT INTO role_permissions (role_id, permission_id)
         SELECT $1, id FROM permissions WHERE code = $2
         ON CONFLICT DO NOTHING`,
        [roleId, code],
      );
    }
  }
  const existingAdmin = await client.query("SELECT id FROM users WHERE username = 'admin'");
  if (existingAdmin.rowCount === 0) {
    const hash = await bcrypt.hash(adminPassword, 10);
    await client.query(
      `INSERT INTO users (id, store_id, username, full_name, password_hash, is_active, must_change_password)
       VALUES ('user-admin','store-main','admin','Administrador',$1,1,1)`,
      [hash],
    );
    await client.query(
      "INSERT INTO user_roles (user_id, role_id) VALUES ('user-admin','role-owner') ON CONFLICT DO NOTHING",
    );
    console.log("Usuario admin creado (cámbiale la contraseña al primer ingreso).");
  } else {
    console.log("El usuario admin ya existía; no se tocó su contraseña.");
  }
  for (const [key, value] of settings) {
    await client.query(
      "INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING",
      [key, value],
    );
  }
  await client.query("COMMIT");
  console.log("Semilla lista.");
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  console.error(error);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
