import {
  audit,
  defaultWarehouseId,
  newId,
  query,
  queryOne,
  todayLocal,
  withTx,
  type Queryable,
} from "../db";
import { requireAnyPermission, requirePermission } from "../auth";
import type { UserInfo } from "../../types";
import type {
  DailyCloseResult,
  DailyInventoryPage,
  DailyInventoryRow,
  InventoryPage,
  InventorySummary,
} from "../../types";

function requireView(user: UserInfo): void {
  requireAnyPermission(user, ["inventory.manage", "reports.view"]);
}

function validateDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("La fecha debe tener el formato AAAA-MM-DD.");
  }
  if (value > todayLocal()) {
    throw new Error("No puedes generar un inventario de una fecha futura.");
  }
  return value;
}

function valueCents(stockMilli: number, costMicros: number): number {
  const raw = BigInt(Math.trunc(stockMilli)) * BigInt(Math.trunc(costMicros));
  const rounded = raw >= 0n ? raw + 5_000_000n : raw - 5_000_000n;
  return Number(rounded / 10_000_000n);
}

export async function getInventorySummary(
  q: Queryable,
  user: UserInfo,
): Promise<InventorySummary> {
  requireView(user);
  const warehouseId = await defaultWarehouseId(q);
  const count = async (sql: string, params: unknown[] = []) =>
    Number((await queryOne<any>(q, sql, params))?.count ?? 0);

  const products = await count("SELECT COUNT(*) AS count FROM products WHERE deleted_at IS NULL");
  const withStock = await count(
    `SELECT COUNT(*) AS count FROM products p
     JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     WHERE p.deleted_at IS NULL AND sb.qty_milli > 0`,
    [warehouseId],
  );
  const outOfStock = await count(
    `SELECT COUNT(*) AS count FROM products p
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     WHERE p.deleted_at IS NULL AND COALESCE(sb.qty_milli,0) <= 0`,
    [warehouseId],
  );
  const lowStock = await count(
    `SELECT COUNT(*) AS count FROM products p
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     WHERE p.deleted_at IS NULL AND p.min_stock_milli > 0
       AND COALESCE(sb.qty_milli,0) <= p.min_stock_milli`,
    [warehouseId],
  );
  const negativeStock = await count(
    `SELECT COUNT(*) AS count FROM products p
     JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     WHERE p.deleted_at IS NULL AND sb.qty_milli < 0`,
    [warehouseId],
  );
  const valueRow = await queryOne<any>(
    q,
    `SELECT COALESCE(CAST(ROUND(SUM(sb.qty_milli * pu.cost_micros / 1000.0) / 10000.0) AS BIGINT),0) AS value
     FROM stock_balances sb
     JOIN product_units pu ON pu.product_id = sb.product_id AND pu.is_default = 1
     WHERE sb.warehouse_id = $1`,
    [warehouseId],
  );
  const todayRow = await queryOne<any>(
    q,
    `SELECT COUNT(*) AS count,
            COALESCE(SUM(CASE WHEN movement_type='PURCHASE' THEN qty_milli ELSE 0 END),0) AS purchases,
            COALESCE(SUM(CASE WHEN movement_type='SALE' THEN qty_milli ELSE 0 END),0) AS sales,
            COALESCE(SUM(CASE WHEN movement_type='ADJUSTMENT' THEN qty_milli ELSE 0 END),0) AS adjustments
     FROM inventory_movements WHERE created_at::date = current_date`,
  );
  const snapshotToday = await count(
    "SELECT COUNT(*) AS count FROM inventory_snapshots WHERE date = current_date",
  );
  const expiredProducts = await count(
    "SELECT COUNT(*) AS count FROM products WHERE deleted_at IS NULL AND expires_at IS NOT NULL AND expires_at < current_date",
  );
  const expiringProducts = await count(
    `SELECT COUNT(*) AS count FROM products WHERE deleted_at IS NULL AND expires_at IS NOT NULL
     AND expires_at >= current_date AND expires_at <= current_date + 30`,
  );

  return {
    products,
    withStock,
    outOfStock,
    lowStock,
    negativeStock,
    inventoryValueCents: Number(valueRow?.value ?? 0),
    todayMovements: Number(todayRow?.count ?? 0),
    todayPurchasesMilli: Number(todayRow?.purchases ?? 0),
    todaySalesMilli: Number(todayRow?.sales ?? 0),
    todayAdjustmentsMilli: Number(todayRow?.adjustments ?? 0),
    todaySnapshotGenerated: snapshotToday > 0,
    expiredProducts,
    expiringProducts,
  };
}

export async function listInventory(
  q: Queryable,
  user: UserInfo,
  queryText: string,
  filter: string,
  limitArg: number,
  offsetArg: number,
): Promise<InventoryPage> {
  requireView(user);
  const warehouseId = await defaultWarehouseId(q);
  const search = queryText.trim();
  const like = `%${search}%`;
  const limit = Math.min(200, Math.max(1, limitArg || 50));
  const offset = Math.max(0, offsetArg || 0);
  const filterSql =
    filter === "low"
      ? "AND p.min_stock_milli > 0 AND COALESCE(sb.qty_milli,0) <= p.min_stock_milli"
      : filter === "out"
        ? "AND COALESCE(sb.qty_milli,0) <= 0"
        : filter === "negative"
          ? "AND COALESCE(sb.qty_milli,0) < 0"
          : "";

  const totalRow = await queryOne<any>(
    q,
    `SELECT COUNT(*) AS count FROM products p
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     WHERE p.deleted_at IS NULL
       AND ($2 = '' OR p.name ILIKE $3 OR p.sku ILIKE $3
            OR EXISTS (SELECT 1 FROM barcodes bc WHERE bc.product_id = p.id AND bc.code ILIKE $3))
       ${filterSql}`,
    [warehouseId, search, like],
  );
  const rows = await query<any>(
    q,
    `SELECT p.id, p.sku, p.name,
            CASE WHEN parent.name IS NOT NULL THEN parent.name || ' / ' || c.name ELSE c.name END AS category,
            b.name AS brand, u.code AS unit, COALESCE(sb.qty_milli,0) AS qty,
            p.min_stock_milli, pu.cost_micros, pu.sale_price_cents,
            (SELECT MAX(created_at) FROM inventory_movements im WHERE im.product_id = p.id) AS last_movement
     FROM products p
     JOIN units u ON u.id = p.base_unit_id
     JOIN product_units pu ON pu.product_id = p.id AND pu.is_default = 1
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN categories parent ON parent.id = c.parent_id
     LEFT JOIN brands b ON b.id = p.brand_id
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     WHERE p.deleted_at IS NULL
       AND ($2 = '' OR p.name ILIKE $3 OR p.sku ILIKE $3
            OR EXISTS (SELECT 1 FROM barcodes bc WHERE bc.product_id = p.id AND bc.code ILIKE $3))
       ${filterSql}
     ORDER BY p.name
     LIMIT $4 OFFSET $5`,
    [warehouseId, search, like, limit, offset],
  );

  return {
    items: rows.map((row) => ({
      productId: row.id,
      sku: row.sku,
      name: row.name,
      category: row.category,
      brand: row.brand,
      unit: row.unit,
      stockMilli: Number(row.qty),
      minStockMilli: Number(row.min_stock_milli),
      costMicros: Number(row.cost_micros),
      priceCents: Number(row.sale_price_cents),
      valueCents: valueCents(Number(row.qty), Number(row.cost_micros)),
      lastMovementAt: row.last_movement ? new Date(row.last_movement).toISOString() : null,
    })),
    total: Number(totalRow?.count ?? 0),
    limit,
    offset,
  };
}

function mapSnapshot(row: any): DailyInventoryRow {
  return {
    id: row.id,
    date: String(row.date).slice(0, 10),
    generatedBy: row.generated_by,
    productsCount: Number(row.products_count),
    openingValueCents: Number(row.opening_value_cents),
    closingValueCents: Number(row.closing_value_cents),
    purchasesMilli: Number(row.purchases_milli),
    salesMilli: Number(row.sales_milli),
    generatedAt: new Date(row.generated_at).toISOString(),
  };
}

async function snapshotById(q: Queryable, id: string): Promise<DailyInventoryRow> {
  const row = await queryOne<any>(
    q,
    `SELECT s.id, s.date, u.full_name AS generated_by, s.products_count, s.opening_value_cents,
            s.closing_value_cents, s.purchases_milli, s.sales_milli, s.generated_at
     FROM inventory_snapshots s LEFT JOIN users u ON u.id = s.generated_by
     WHERE s.id = $1`,
    [id],
  );
  if (!row) throw new Error("El inventario diario no existe.");
  return mapSnapshot(row);
}

export async function generateDailyInventory(
  user: UserInfo,
  dateArg: string | null,
  regenerate: boolean,
): Promise<DailyInventoryRow> {
  requirePermission(user, "inventory.manage");
  const dateStr = validateDate(dateArg ?? todayLocal());

  return withTx(async (client) => {
    const warehouseId = await defaultWarehouseId(client);
    const existing = await queryOne<any>(
      client,
      "SELECT id FROM inventory_snapshots WHERE date = $1::date",
      [dateStr],
    );
    if (existing && !regenerate) {
      throw new Error(`Ya existe un inventario generado para el ${dateStr}. Usa «Regenerar» para reemplazarlo.`);
    }
    if (existing) {
      await client.query("DELETE FROM inventory_snapshots WHERE id = $1", [existing.id]);
    }
    const isToday = dateStr === todayLocal();

    const rows = await query<any>(
      client,
      `SELECT p.id, p.sku, p.name, u.code AS unit,
              CASE WHEN $2::date = current_date THEN pu.cost_micros
                   ELSE COALESCE((
                       SELECT im.unit_cost_micros FROM inventory_movements im
                       WHERE im.product_id = p.id AND im.created_at::date <= $2::date
                         AND im.unit_cost_micros > 0
                       ORDER BY im.created_at DESC, im.seq DESC LIMIT 1
                   ), pu.cost_micros)
              END AS cost,
              COALESCE(sb.qty_milli,0) AS current_qty,
              COALESCE(day.purchases,0) AS purchases,
              COALESCE(day.sales,0) AS sales,
              COALESCE(day.cancels,0) AS cancels,
              COALESCE(day.adjusts,0) AS adjusts,
              COALESCE(day.initials,0) AS initials,
              COALESCE(day.other,0) AS other,
              COALESCE(afterq.qty,0) AS after_qty
       FROM products p
       JOIN units u ON u.id = p.base_unit_id
       JOIN product_units pu ON pu.product_id = p.id AND pu.is_default = 1
       LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
       LEFT JOIN (
           SELECT product_id,
                  SUM(CASE WHEN movement_type='PURCHASE' THEN qty_milli ELSE 0 END) AS purchases,
                  SUM(CASE WHEN movement_type='SALE' THEN qty_milli ELSE 0 END) AS sales,
                  SUM(CASE WHEN movement_type='SALE_CANCEL' THEN qty_milli ELSE 0 END) AS cancels,
                  SUM(CASE WHEN movement_type='ADJUSTMENT' THEN qty_milli ELSE 0 END) AS adjusts,
                  SUM(CASE WHEN movement_type='INITIAL_STOCK' THEN qty_milli ELSE 0 END) AS initials,
                  SUM(CASE WHEN movement_type NOT IN ('PURCHASE','SALE','SALE_CANCEL','ADJUSTMENT','INITIAL_STOCK') THEN qty_milli ELSE 0 END) AS other
           FROM inventory_movements
           WHERE created_at::date = $2::date
           GROUP BY product_id
       ) day ON day.product_id = p.id
       LEFT JOIN (
           SELECT product_id, SUM(qty_milli) AS qty
           FROM inventory_movements
           WHERE created_at::date > $2::date
           GROUP BY product_id
       ) afterq ON afterq.product_id = p.id
       WHERE p.deleted_at IS NULL`,
      [warehouseId, dateStr],
    );

    const snapshotId = newId();
    await client.query(
      "INSERT INTO inventory_snapshots (id, date, generated_by) VALUES ($1,$2::date,$3)",
      [snapshotId, dateStr, user.id],
    );

    let productsCount = 0;
    let openingValue = 0;
    let closingValue = 0;
    let totalPurchases = 0;
    let totalSales = 0;

    for (const row of rows) {
      const current = Number(row.current_qty);
      const purchases = Number(row.purchases);
      const sales = Number(row.sales);
      const cancels = Number(row.cancels);
      const adjusts = Number(row.adjusts) + Number(row.other);
      const initials = Number(row.initials);
      const afterQty = Number(row.after_qty);
      const closing = isToday ? current : current - afterQty;
      const dayNet = purchases + sales + cancels + Number(row.adjusts) + initials + Number(row.other);
      const opening = closing - dayNet;
      if (opening === 0 && closing === 0 && dayNet === 0) continue;
      const cost = Number(row.cost);
      const value = valueCents(closing, cost);
      productsCount += 1;
      openingValue += valueCents(opening, cost);
      closingValue += value;
      totalPurchases += purchases;
      totalSales += sales;
      await client.query(
        `INSERT INTO inventory_snapshot_items
         (id, snapshot_id, product_id, sku, name, unit, opening_milli, purchases_milli, sales_milli,
          cancellations_milli, adjustments_milli, initial_milli, closing_milli, unit_cost_micros, value_cents)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          newId(), snapshotId, row.id, row.sku, row.name, row.unit,
          opening, purchases, sales, cancels, adjusts, initials, closing, cost, value,
        ],
      );
    }

    await client.query(
      `UPDATE inventory_snapshots
       SET products_count=$1, opening_value_cents=$2, closing_value_cents=$3,
           purchases_milli=$4, sales_milli=$5
       WHERE id=$6`,
      [productsCount, openingValue, closingValue, totalPurchases, totalSales, snapshotId],
    );
    await audit(client, user.id, "DAILY_INVENTORY_GENERATED", "inventory_snapshot", snapshotId, {
      date: dateStr,
      productsCount,
      closingValueCents: closingValue,
      regenerated: Boolean(existing),
    });
    return snapshotById(client, snapshotId);
  });
}

export async function listDailyInventories(
  q: Queryable,
  user: UserInfo,
  limitArg: number,
): Promise<DailyInventoryRow[]> {
  requireView(user);
  const limit = Math.min(100, Math.max(1, limitArg || 30));
  const rows = await query<any>(
    q,
    `SELECT s.id, s.date, u.full_name AS generated_by, s.products_count, s.opening_value_cents,
            s.closing_value_cents, s.purchases_milli, s.sales_milli, s.generated_at
     FROM inventory_snapshots s LEFT JOIN users u ON u.id = s.generated_by
     ORDER BY s.date DESC LIMIT $1`,
    [limit],
  );
  return rows.map(mapSnapshot);
}

export async function getDailyInventory(
  q: Queryable,
  user: UserInfo,
  dateArg: string,
  queryText: string,
  limitArg: number,
  offsetArg: number,
): Promise<DailyInventoryPage> {
  requireView(user);
  const dateStr = validateDate(dateArg);
  const snap = await queryOne<any>(q, "SELECT id FROM inventory_snapshots WHERE date = $1::date", [dateStr]);
  if (!snap) {
    throw new Error(`Aún no se genera el inventario del ${dateStr}. Genera el inventario diario primero.`);
  }
  const snapshot = await snapshotById(q, snap.id);
  const search = queryText.trim();
  const like = `%${search}%`;
  const limit = Math.min(200, Math.max(1, limitArg || 100));
  const offset = Math.max(0, offsetArg || 0);
  const totalRow = await queryOne<any>(
    q,
    "SELECT COUNT(*) AS count FROM inventory_snapshot_items WHERE snapshot_id = $1 AND ($2 = '' OR name ILIKE $3 OR sku ILIKE $3)",
    [snap.id, search, like],
  );
  const items = await query<any>(
    q,
    `SELECT sku, name, unit, opening_milli, purchases_milli, sales_milli,
            cancellations_milli, adjustments_milli, initial_milli,
            closing_milli, unit_cost_micros, value_cents
     FROM inventory_snapshot_items
     WHERE snapshot_id = $1 AND ($2 = '' OR name ILIKE $3 OR sku ILIKE $3)
     ORDER BY name LIMIT $4 OFFSET $5`,
    [snap.id, search, like, limit, offset],
  );
  return {
    snapshot,
    items: items.map((item: any) => ({
      sku: item.sku,
      name: item.name,
      unit: item.unit,
      openingMilli: Number(item.opening_milli),
      purchasesMilli: Number(item.purchases_milli),
      salesMilli: Number(item.sales_milli),
      cancellationsMilli: Number(item.cancellations_milli),
      adjustmentsMilli: Number(item.adjustments_milli),
      initialMilli: Number(item.initial_milli),
      closingMilli: Number(item.closing_milli),
      unitCostMicros: Number(item.unit_cost_micros),
      valueCents: Number(item.value_cents),
    })),
    total: Number(totalRow?.count ?? 0),
    limit,
    offset,
  };
}

function csvEscape(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export async function exportDailyInventoryCsv(
  q: Queryable,
  user: UserInfo,
  dateArg: string,
): Promise<string> {
  const page = await getDailyInventory(q, user, dateArg, "", 10000, 0);
  const snap = page.snapshot;
  const lines: string[] = [
    `Inventario diario Fabamarket,${csvEscape(snap.date)}`,
    `Valor apertura (S/),${(snap.openingValueCents / 100).toFixed(2)}`,
    `Valor cierre (S/),${(snap.closingValueCents / 100).toFixed(2)}`,
    `Productos,${snap.productsCount}`,
    "",
    "sku,producto,unidad,apertura,compras,ventas,anulaciones,ajustes,stock_inicial,cierre,costo_unitario,valor_cierre",
  ];
  for (const item of page.items) {
    lines.push(
      [
        csvEscape(item.sku),
        csvEscape(item.name),
        csvEscape(item.unit),
        (item.openingMilli / 1000).toFixed(3),
        (item.purchasesMilli / 1000).toFixed(3),
        (item.salesMilli / 1000).toFixed(3),
        (item.cancellationsMilli / 1000).toFixed(3),
        (item.adjustmentsMilli / 1000).toFixed(3),
        (item.initialMilli / 1000).toFixed(3),
        (item.closingMilli / 1000).toFixed(3),
        (item.unitCostMicros / 1_000_000).toFixed(4),
        (item.valueCents / 100).toFixed(2),
      ].join(","),
    );
  }
  return lines.join("\n") + "\n";
}

export async function ensureDailyClose(
  user: UserInfo,
): Promise<DailyCloseResult> {
  const { getPool } = await import("../db");
  const q = getPool();
  const today = todayLocal();
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const existing = await queryOne<any>(
    q,
    "SELECT id FROM inventory_snapshots WHERE date = $1::date",
    [yesterday],
  );
  let generatedDate: string | null = null;
  if (!existing) {
    await generateDailyInventory(user, yesterday, false);
    generatedDate = yesterday;
  }
  void today;
  return {
    generatedDate,
    snapshotExists: Boolean(existing),
    backupCreated: false,
    backupFile: null,
  };
}
