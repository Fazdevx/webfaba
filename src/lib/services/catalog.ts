import {
  audit,
  defaultWarehouseId,
  newId,
  query,
  queryOne,
  withTx,
  type Queryable,
} from "../db";
import { requireAnyPermission, requirePermission } from "../auth";
import type { UserInfo } from "../../types";
import type {
  DashboardStats,
  ListProductsFilters,
  Product,
  ProductEditDetail,
  ProductFilterOptions,
  ProductPage,
  SaveProductInput,
} from "../../types";

function marginBps(salePriceCents: number, costMicros: number, taxRateBps: number): number | null {
  if (salePriceCents <= 0) return null;
  const factor = 1 + taxRateBps / 10_000;
  const netPriceCents = salePriceCents / factor;
  const costCents = costMicros / 10_000;
  if (netPriceCents <= 0) return null;
  return Math.round(((netPriceCents - costCents) / netPriceCents) * 10_000);
}

const PRODUCT_SELECT = `
  SELECT p.id AS id,
         p.sku AS sku,
         p.name AS name,
         CASE WHEN parent.name IS NOT NULL THEN parent.name || ' / ' || c.name ELSE c.name END AS category,
         b.name AS brand,
         u.code AS unit,
         (SELECT code FROM barcodes WHERE product_id = p.id AND is_primary = 1 ORDER BY created_at LIMIT 1) AS barcode,
         pu.sale_price_cents AS "salePriceCents",
         pu.cost_micros AS "costMicros",
         COALESCE(sb.qty_milli, 0) AS "stockMilli",
         p.min_stock_milli AS "minStockMilli",
         p.review_required AS "reviewRequired",
         p.tax_rate_bps AS "taxRateBps",
         p.expires_at AS "expiresAt"
  FROM products p
  JOIN product_units pu ON pu.product_id = p.id AND pu.is_default = 1
  JOIN units u ON u.id = p.base_unit_id
  LEFT JOIN categories c ON c.id = p.category_id
  LEFT JOIN categories parent ON parent.id = c.parent_id
  LEFT JOIN brands b ON b.id = p.brand_id
  LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
`;

function mapProduct(row: any): Product {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    category: row.category,
    brand: row.brand,
    unit: row.unit,
    barcode: row.barcode,
    salePriceCents: Number(row.salePriceCents),
    costMicros: Number(row.costMicros),
    stockMilli: Number(row.stockMilli),
    minStockMilli: Number(row.minStockMilli),
    marginBps: marginBps(Number(row.salePriceCents), Number(row.costMicros), Number(row.taxRateBps)),
    reviewRequired: Number(row.reviewRequired) !== 0,
    expiresAt: row.expiresAt ? String(row.expiresAt).slice(0, 10) : null,
  };
}

const PRODUCT_SORTS: Record<string, string> = {
  name: "p.name",
  expiry: "(p.expires_at IS NULL), p.expires_at ASC, p.name",
  stockAsc: "COALESCE(sb.qty_milli, 0) ASC, p.name",
  priceDesc: "pu.sale_price_cents DESC, p.name",
  priceAsc: "pu.sale_price_cents ASC, p.name",
};

export async function listProducts(
  q: Queryable,
  user: UserInfo,
  queryText: string | null,
  limitArg: number | null,
  offsetArg: number | null,
  filters?: ListProductsFilters | null,
): Promise<ProductPage> {
  requireAnyPermission(user, ["inventory.manage", "reports.view"]);
  const warehouseId = await defaultWarehouseId(q);
  const search = (queryText ?? "").trim();
  const like = `%${search}%`;
  const limit = Math.min(200, Math.max(1, limitArg ?? 50));
  const offset = Math.max(0, offsetArg ?? 0);

  const params: unknown[] = [warehouseId, search, like];
  const addParam = (value: unknown): string => {
    params.push(value);
    return `$${params.length}`;
  };

  let where = `p.deleted_at IS NULL
       AND ($2 = '' OR p.name ILIKE $3 OR p.sku ILIKE $3
            OR EXISTS (SELECT 1 FROM barcodes bc WHERE bc.product_id = p.id AND bc.code ILIKE $3))`;

  const categoryId = (filters?.categoryId ?? "").trim();
  if (categoryId === "__none__") {
    where += "\n       AND p.category_id IS NULL";
  } else if (categoryId && categoryId !== "all") {
    const ph = addParam(categoryId);
    // Una categoría padre incluye a sus hijas; una hija solo a sí misma.
    where += `\n       AND (p.category_id = ${ph}
            OR EXISTS (SELECT 1 FROM categories cc WHERE cc.id = p.category_id AND cc.parent_id = ${ph}))`;
  }

  const brand = (filters?.brand ?? "").trim();
  if (brand && brand !== "all") {
    where += `\n       AND b.name ILIKE ${addParam(brand)}`;
  }

  switch (filters?.stockFilter) {
    case "in":
      where += "\n       AND COALESCE(sb.qty_milli, 0) > 0";
      break;
    case "low":
      where += "\n       AND p.min_stock_milli > 0 AND COALESCE(sb.qty_milli, 0) <= p.min_stock_milli";
      break;
    case "out":
      where += "\n       AND COALESCE(sb.qty_milli, 0) <= 0";
      break;
    case "negative":
      where += "\n       AND COALESCE(sb.qty_milli, 0) < 0";
      break;
    default:
      break;
  }

  switch (filters?.expiryFilter) {
    case "expired":
      where += "\n       AND p.expires_at IS NOT NULL AND p.expires_at < current_date";
      break;
    case "soon":
      where += "\n       AND p.expires_at >= current_date AND p.expires_at <= current_date + 30";
      break;
    case "valid":
      where += "\n       AND p.expires_at > current_date + 30";
      break;
    case "none":
      where += "\n       AND p.expires_at IS NULL";
      break;
    default:
      break;
  }

  const orderBy = PRODUCT_SORTS[String(filters?.sort ?? "name")] ?? PRODUCT_SORTS.name;
  const limitPh = addParam(limit);
  const offsetPh = addParam(offset);

  const totalRow = await queryOne<{ count: string }>(
    q,
    `SELECT COUNT(*) AS count
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN categories parent ON parent.id = c.parent_id
     LEFT JOIN brands b ON b.id = p.brand_id
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     WHERE ${where}`,
    params.slice(0, -2),
  );
  const rows = await query<any>(
    q,
    `${PRODUCT_SELECT}
     WHERE ${where}
     ORDER BY ${orderBy}
     LIMIT ${limitPh} OFFSET ${offsetPh}`,
    params,
  );
  return { items: rows.map(mapProduct), total: Number(totalRow?.count ?? 0), limit, offset };
}

export async function listProductFilterOptions(
  q: Queryable,
  user: UserInfo,
): Promise<ProductFilterOptions> {
  requireAnyPermission(user, ["inventory.manage", "reports.view"]);
  const warehouseId = await defaultWarehouseId(q);

  const categoryRows = await query<any>(
    q,
    `SELECT c.id,
            CASE WHEN parent.id IS NOT NULL THEN parent.name || ' / ' || c.name ELSE c.name END AS label,
            (c.parent_id IS NULL) AS is_parent,
            (SELECT COUNT(*) FROM products p
             WHERE p.deleted_at IS NULL
               AND (p.category_id = c.id
                    OR EXISTS (SELECT 1 FROM categories child
                               WHERE child.id = p.category_id AND child.parent_id = c.id))) AS cnt
     FROM categories c
     LEFT JOIN categories parent ON parent.id = c.parent_id
     ORDER BY COALESCE(parent.name, c.name), c.name`,
  );
  const noneRow = await queryOne<any>(
    q,
    "SELECT COUNT(*) AS cnt FROM products WHERE deleted_at IS NULL AND category_id IS NULL",
  );

  const categories: ProductFilterOptions["categories"] = categoryRows
    .filter((row) => Number(row.cnt) > 0)
    .map((row) => ({
      id: row.id,
      label: row.label,
      productCount: Number(row.cnt),
      isParent: row.is_parent === true || row.is_parent === 1 || row.is_parent === "1",
    }));
  const noneCount = Number(noneRow?.cnt ?? 0);
  if (noneCount > 0) {
    categories.unshift({ id: "__none__", label: "Sin categoría", productCount: noneCount, isParent: false });
  }

  const brandRows = await query<any>(
    q,
    `SELECT b.name, COUNT(p.id) AS cnt
     FROM brands b
     JOIN products p ON p.brand_id = b.id AND p.deleted_at IS NULL
     GROUP BY b.name
     ORDER BY cnt DESC, b.name`,
  );

  const countRow = await queryOne<any>(
    q,
    `SELECT COUNT(*) AS total,
            COUNT(*) FILTER (WHERE COALESCE(sb.qty_milli, 0) <= 0) AS out_of_stock,
            COUNT(*) FILTER (WHERE p.min_stock_milli > 0 AND COALESCE(sb.qty_milli, 0) <= p.min_stock_milli) AS low_stock,
            COUNT(*) FILTER (WHERE COALESCE(sb.qty_milli, 0) < 0) AS negative_stock,
            COUNT(*) FILTER (WHERE p.expires_at IS NOT NULL AND p.expires_at < current_date) AS expired,
            COUNT(*) FILTER (WHERE p.expires_at >= current_date AND p.expires_at <= current_date + 30) AS expiring_soon,
            COUNT(*) FILTER (WHERE p.expires_at IS NULL) AS no_expiry
     FROM products p
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     WHERE p.deleted_at IS NULL`,
    [warehouseId],
  );

  return {
    categories,
    brands: brandRows.map((row) => ({ name: row.name, productCount: Number(row.cnt) })),
    counts: {
      total: Number(countRow?.total ?? 0),
      outOfStock: Number(countRow?.out_of_stock ?? 0),
      lowStock: Number(countRow?.low_stock ?? 0),
      negativeStock: Number(countRow?.negative_stock ?? 0),
      expired: Number(countRow?.expired ?? 0),
      expiringSoon: Number(countRow?.expiring_soon ?? 0),
      noExpiry: Number(countRow?.no_expiry ?? 0),
    },
  };
}

export async function findProductByBarcode(
  q: Queryable,
  user: UserInfo,
  barcodeText: string,
): Promise<Product | null> {
  requireAnyPermission(user, ["inventory.manage", "reports.view"]);
  const barcode = barcodeText.trim();
  if (!barcode) return null;
  const warehouseId = await defaultWarehouseId(q);
  const row = await queryOne<any>(
    q,
    `${PRODUCT_SELECT}
     JOIN barcodes bc2 ON bc2.product_id = p.id
     WHERE p.deleted_at IS NULL AND bc2.code = $2
     LIMIT 1`,
    [warehouseId, barcode],
  );
  return row ? mapProduct(row) : null;
}

export async function getDashboardStats(q: Queryable, user: UserInfo): Promise<DashboardStats> {
  requirePermission(user, "reports.view");
  const warehouseId = await defaultWarehouseId(q);
  const count = async (sql: string, params: unknown[] = []) =>
    Number((await queryOne<any>(q, sql, params))?.count ?? 0);

  const products = await count("SELECT COUNT(*) AS count FROM products WHERE deleted_at IS NULL");
  const categories = await count("SELECT COUNT(*) AS count FROM categories");
  const brands = await count("SELECT COUNT(*) AS count FROM brands");
  const reviewRequired = await count(
    "SELECT COUNT(*) AS count FROM products WHERE deleted_at IS NULL AND review_required = 1",
  );
  const outOfStock = await count(
    `SELECT COUNT(*) AS count FROM products p
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     WHERE p.deleted_at IS NULL AND COALESCE(sb.qty_milli, 0) <= 0`,
    [warehouseId],
  );
  const lowStock = await count(
    `SELECT COUNT(*) AS count FROM products p
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     WHERE p.deleted_at IS NULL AND p.min_stock_milli > 0
       AND COALESCE(sb.qty_milli, 0) <= p.min_stock_milli`,
    [warehouseId],
  );
  const stockUnits = await queryOne<any>(
    q,
    "SELECT COALESCE(SUM(qty_milli),0) AS count FROM stock_balances WHERE warehouse_id = $1",
    [warehouseId],
  );
  const inventoryMicros = await queryOne<any>(
    q,
    `SELECT COALESCE(SUM(sb.qty_milli * pu.cost_micros / 1000),0) AS value
     FROM stock_balances sb
     JOIN product_units pu ON pu.product_id = sb.product_id AND pu.is_default = 1
     WHERE sb.warehouse_id = $1`,
    [warehouseId],
  );
  const salesToday = await queryOne<any>(
    q,
    `SELECT COALESCE(SUM(total_cents),0) AS count FROM sales
     WHERE status = 'COMPLETED' AND created_at::date = current_date`,
  );
  const expiredProducts = await count(
    "SELECT COUNT(*) AS count FROM products WHERE deleted_at IS NULL AND expires_at IS NOT NULL AND expires_at < current_date",
  );
  const expiringProducts = await count(
    `SELECT COUNT(*) AS count FROM products WHERE deleted_at IS NULL AND expires_at IS NOT NULL
     AND expires_at >= current_date AND expires_at <= current_date + 30`,
  );
  const lastImport = await queryOne<any>(
    q,
    `SELECT id, file_name, total_rows, imported_count, updated_count, warning_count,
            error_count, status, created_at
     FROM imports ORDER BY created_at DESC LIMIT 1`,
  );
  const currencyRow = await queryOne<any>(
    q,
    "SELECT value FROM settings WHERE key = 'company.currency'",
  );

  return {
    products,
    categories,
    brands,
    outOfStock,
    lowStock,
    reviewRequired,
    inventoryValueCents: Math.trunc(Number(inventoryMicros?.value ?? 0) / 10_000),
    stockUnitsMilli: Number(stockUnits?.count ?? 0),
    salesTodayCents: Number(salesToday?.count ?? 0),
    expiredProducts,
    expiringProducts,
    currency: currencyRow?.value ?? "PEN",
    lastImport: lastImport
      ? {
          id: lastImport.id,
          fileName: lastImport.file_name,
          totalRows: Number(lastImport.total_rows),
          importedCount: Number(lastImport.imported_count),
          updatedCount: Number(lastImport.updated_count),
          warningCount: Number(lastImport.warning_count),
          errorCount: Number(lastImport.error_count),
          status: lastImport.status,
          createdAt: new Date(lastImport.created_at).toISOString(),
        }
      : null,
  };
}

async function findOrCreateBrand(q: Queryable, name: string | null | undefined): Promise<string | null> {
  const clean = (name ?? "").trim();
  if (!clean) return null;
  const existing = await queryOne<any>(q, "SELECT id FROM brands WHERE name ILIKE $1 LIMIT 1", [clean]);
  if (existing) return existing.id;
  const id = newId();
  await q.query("INSERT INTO brands (id, name) VALUES ($1,$2)", [id, clean]);
  return id;
}

async function resolveCategory(
  q: Queryable,
  raw: string | null | undefined,
): Promise<string | null> {
  const clean = (raw ?? "").trim();
  if (!clean) return null;
  const splitAt = clean.indexOf(" / ");
  if (splitAt >= 0) {
    const parentName = clean.slice(0, splitAt).trim();
    const childName = clean.slice(splitAt + 3).trim();
    if (!childName) {
      const existing = await queryOne<any>(
        q,
        "SELECT id FROM categories WHERE name ILIKE $1 AND parent_id IS NULL LIMIT 1",
        [parentName],
      );
      if (existing) return existing.id;
      const id = newId();
      await q.query("INSERT INTO categories (id, parent_id, name) VALUES ($1,NULL,$2)", [id, parentName]);
      return id;
    }
    let parent = await queryOne<any>(
      q,
      "SELECT id FROM categories WHERE name ILIKE $1 AND parent_id IS NULL LIMIT 1",
      [parentName],
    );
    if (!parent) {
      const pid = newId();
      await q.query("INSERT INTO categories (id, parent_id, name) VALUES ($1,NULL,$2)", [pid, parentName]);
      parent = { id: pid };
    }
    const child = await queryOne<any>(
      q,
      "SELECT id FROM categories WHERE name ILIKE $1 AND parent_id = $2 LIMIT 1",
      [childName, parent.id],
    );
    if (child) return child.id;
    const cid = newId();
    await q.query("INSERT INTO categories (id, parent_id, name) VALUES ($1,$2,$3)", [cid, parent.id, childName]);
    return cid;
  }
  const existing = await queryOne<any>(
    q,
    "SELECT id FROM categories WHERE name ILIKE $1 ORDER BY parent_id IS NOT NULL DESC LIMIT 1",
    [clean],
  );
  if (existing) return existing.id;
  const id = newId();
  await q.query("INSERT INTO categories (id, parent_id, name) VALUES ($1,NULL,$2)", [id, clean]);
  return id;
}

export async function getProductEdit(
  q: Queryable,
  user: UserInfo,
  productId: string,
): Promise<ProductEditDetail> {
  requireAnyPermission(user, ["inventory.manage", "reports.view"]);
  const warehouseId = await defaultWarehouseId(q);
  const row = await queryOne<any>(
    q,
    `SELECT p.id, p.sku, p.name, p.description,
            CASE WHEN parent.name IS NOT NULL THEN parent.name || ' / ' || c.name ELSE c.name END AS category,
            b.name AS brand, p.tax_rate_bps, p.min_stock_milli, p.max_stock_milli,
            COALESCE(sb.qty_milli, 0) AS qty, p.is_active, p.review_required, p.review_notes,
            p.expires_at
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN categories parent ON parent.id = c.parent_id
     LEFT JOIN brands b ON b.id = p.brand_id
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $2
     WHERE p.id = $1 AND p.deleted_at IS NULL`,
    [productId, warehouseId],
  );
  if (!row) throw new Error("El producto no existe.");
  const barcodes = await query<{ code: string }>(
    q,
    "SELECT code FROM barcodes WHERE product_id = $1 ORDER BY is_primary DESC, code",
    [productId],
  );
  const units = await query<any>(
    q,
    `SELECT id, name, factor_milli, sale_price_cents, cost_micros, is_default
     FROM product_units WHERE product_id = $1 ORDER BY is_default DESC, factor_milli`,
    [productId],
  );
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    description: row.description,
    category: row.category,
    brand: row.brand,
    taxRateBps: Number(row.tax_rate_bps),
    minStockMilli: Number(row.min_stock_milli),
    maxStockMilli: Number(row.max_stock_milli),
    stockMilli: Number(row.qty),
    isActive: Number(row.is_active) !== 0,
    reviewRequired: Number(row.review_required) !== 0,
    reviewNotes: row.review_notes,
    expiresAt: row.expires_at ? String(row.expires_at).slice(0, 10) : null,
    barcodes: barcodes.map((b) => b.code),
    units: units.map((u) => ({
      id: u.id,
      name: u.name,
      factorMilli: Number(u.factor_milli),
      priceCents: Number(u.sale_price_cents),
      costMicros: Number(u.cost_micros),
      isDefault: Number(u.is_default) !== 0,
    })),
  };
}

export async function saveProduct(
  q: Queryable,
  user: UserInfo,
  input: SaveProductInput,
): Promise<ProductEditDetail> {
  requirePermission(user, "inventory.manage");
  const sku = input.sku.trim();
  const name = input.name.trim();
  if (!sku || !name) throw new Error("El SKU y el nombre son obligatorios.");
  if (input.salePriceCents < 0 || input.costMicros < 0) {
    throw new Error("El precio y el costo no pueden ser negativos.");
  }
  if (input.taxRateBps < 0 || input.taxRateBps > 10_000) {
    throw new Error("La tasa de impuesto no es válida.");
  }
  const expiresAt = (input.expiresAt ?? "").trim() || null;
  if (expiresAt && !/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) {
    throw new Error("La fecha de vencimiento debe tener el formato AAAA-MM-DD.");
  }
  const barcode = (input.barcode ?? "").trim() || null;
  if (barcode) {
    const owner = await queryOne<any>(q, "SELECT product_id FROM barcodes WHERE code = $1 LIMIT 1", [barcode]);
    if (owner && owner.product_id !== (input.id ?? null)) {
      throw new Error(`El código de barras «${barcode}» ya pertenece a otro producto.`);
    }
  }

  return withTx(async (client) => {
    const categoryId = await resolveCategory(client, input.categoryName);
    const brandId = await findOrCreateBrand(client, input.brandName);
    let productId: string;

    if (input.id) {
      const exists = await queryOne<any>(client, "SELECT id FROM products WHERE id = $1 AND deleted_at IS NULL", [input.id]);
      if (!exists) throw new Error("El producto no existe.");
      const dup = await queryOne<any>(
        client,
        "SELECT id FROM products WHERE sku = $1 AND id <> $2 AND deleted_at IS NULL",
        [sku, input.id],
      );
      if (dup) throw new Error(`Ya existe otro producto con el SKU «${sku}».`);
      await client.query(
        `UPDATE products SET sku=$1, name=$2, description=$3, category_id=$4, brand_id=$5,
            tax_rate_bps=$6, min_stock_milli=$7, max_stock_milli=$8, is_active=$9,
            review_required = CASE WHEN $10 THEN 0 ELSE review_required END,
            review_notes = CASE WHEN $10 THEN NULL ELSE review_notes END,
            expires_at=$11, updated_at=now()
         WHERE id=$12`,
        [
          sku, name, (input.description ?? "").trim() || null, categoryId, brandId,
          input.taxRateBps, Math.max(0, input.minStockMilli), Math.max(0, input.maxStockMilli),
          input.isActive ? 1 : 0, input.clearReview ? 1 : 0, expiresAt, input.id,
        ],
      );
      await client.query(
        "UPDATE product_units SET sale_price_cents=$1, cost_micros=$2 WHERE product_id=$3 AND is_default=1",
        [Math.max(0, input.salePriceCents), Math.max(0, input.costMicros), input.id],
      );
      productId = input.id;
    } else {
      const dup = await queryOne<any>(client, "SELECT id FROM products WHERE sku = $1 AND deleted_at IS NULL", [sku]);
      if (dup) throw new Error(`Ya existe un producto con el SKU «${sku}».`);
      const baseUnit = await queryOne<any>(client, "SELECT id FROM units WHERE code = 'UNIDAD'");
      const baseUnitId = baseUnit?.id ?? "unit-unidad";
      productId = newId();
      await client.query(
        `INSERT INTO products (id, sku, name, description, category_id, brand_id, base_unit_id,
            tax_rate_bps, min_stock_milli, max_stock_milli, is_active, review_required, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,$12)`,
        [
          productId, sku, name, (input.description ?? "").trim() || null, categoryId, brandId, baseUnitId,
          input.taxRateBps, Math.max(0, input.minStockMilli), Math.max(0, input.maxStockMilli),
          input.isActive ? 1 : 0, expiresAt,
        ],
      );
      await client.query(
        `INSERT INTO product_units (id, product_id, unit_id, name, factor_milli, sale_price_cents, cost_micros, is_default)
         VALUES ($1,$2,$3,'UNIDAD',1000,$4,$5,1)`,
        [newId(), productId, baseUnitId, Math.max(0, input.salePriceCents), Math.max(0, input.costMicros)],
      );
    }

    if (barcode) {
      const exists = await queryOne<any>(client, "SELECT id FROM barcodes WHERE code = $1", [barcode]);
      if (!exists) {
        await client.query("INSERT INTO barcodes (id, product_id, code, kind, is_primary) VALUES ($1,$2,$3,'EAN',0)", [
          newId(), productId, barcode,
        ]);
      }
    }
    await audit(client, user.id, "PRODUCT_SAVED", "product", productId, { sku, name });
    return getProductEdit(client, user, productId);
  });
}

export async function adjustStock(
  q: Queryable,
  user: UserInfo,
  productId: string,
  countedMilli: number,
  reason?: string | null,
): Promise<ProductEditDetail> {
  requirePermission(user, "inventory.manage");
  if (countedMilli < 0) throw new Error("El conteo no puede ser negativo.");
  return withTx(async (client) => {
    const warehouseId = await defaultWarehouseId(client);
    const row = await queryOne<any>(
      client,
      `SELECT p.name, pu.cost_micros, pq.id AS unit_id
       FROM products p
       JOIN product_units pu ON pu.product_id = p.id AND pu.is_default = 1
       JOIN product_units pq ON pq.product_id = p.id AND pq.is_default = 1
       WHERE p.id = $1 AND p.deleted_at IS NULL`,
      [productId],
    );
    if (!row) throw new Error("El producto no existe.");
    const currentRow = await queryOne<any>(
      client,
      "SELECT qty_milli FROM stock_balances WHERE product_id = $1 AND warehouse_id = $2",
      [productId, warehouseId],
    );
    const current = Number(currentRow?.qty_milli ?? 0);
    const delta = countedMilli - current;
    if (delta === 0) {
      throw new Error("El conteo coincide con el stock actual; no hay ajuste que registrar.");
    }
    await client.query(
      `INSERT INTO stock_balances (product_id, warehouse_id, qty_milli, updated_at)
       VALUES ($1,$2,$3,now())
       ON CONFLICT (product_id, warehouse_id)
       DO UPDATE SET qty_milli = EXCLUDED.qty_milli, updated_at = now()`,
      [productId, warehouseId, countedMilli],
    );
    const storeId = (await queryOne<any>(client, "SELECT id FROM stores ORDER BY created_at LIMIT 1"))?.id ?? "store-main";
    await client.query(
      `INSERT INTO inventory_movements
       (id, store_id, warehouse_id, product_id, product_unit_id, movement_type, qty_milli, unit_cost_micros, reference_type, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,'ADJUSTMENT',$6,$7,'COUNT',$8,$9)`,
      [
        newId(), storeId, warehouseId, productId, row.unit_id, delta,
        Number(row.cost_micros), (reason ?? "").trim() || "Conteo físico", user.id,
      ],
    );
    await audit(client, user.id, "STOCK_ADJUSTED", "product", productId, {
      name: row.name, from: current, to: countedMilli,
    });
    return getProductEdit(client, user, productId);
  });
}
