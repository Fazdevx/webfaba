import { createHash } from "node:crypto";
import * as XLSX from "xlsx";
import {
  audit,
  defaultWarehouseId,
  newId,
  query,
  queryOne,
  withTx,
  type Queryable,
} from "../db";
import { requirePermission } from "../auth";
import type { UserInfo } from "../../types";
import type { ImportSummary } from "../../types";

const COL = {
  CODIGO: 1,
  COD_BARRAS: 2,
  OTROS: 3,
  NOMBRE: 4,
  CATEGORIA: 5,
  SUBCATEGORIA: 6,
  DESCRIPCION: 8,
  MARCA: 10,
  PRECIO: 12,
  STOCK: 13,
  COSTO: 14,
  TOTAL_COSTO: 15,
  CONVERSION: 16,
  STOCK_REF: 17,
  STOCK_MIN: 18,
  STOCK_MAX: 19,
  UNIDAD: 20,
} as const;

type Issue = { row: number; level: string; message: string; product: string | null };

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function cellNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value === null || value === undefined) return null;
  const cleaned = String(value).trim().replace(/\s+/g, "").replace(",", ".");
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function cleanCode(value: string): string {
  return value.trim().replace(/\s+/g, "");
}

function splitCodes(value: string): string[] {
  return value
    .split(/[\s,;|]+/)
    .map(cleanCode)
    .filter(Boolean);
}

function parseNumberText(text: string): number | null {
  const cleaned = text.trim().replace(/\s+/g, "").replace(",", ".");
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeCost(
  cost: number,
  totalCost: number,
  name: string,
  row: number,
  issues: Issue[],
): { costNet: number; taxRateBps: number } {
  if (cost <= 0) return { costNet: 0, taxRateBps: 1800 };
  if (totalCost <= 0) return { costNet: cost, taxRateBps: 1800 };
  const ratio = totalCost / cost;
  if (Math.abs(ratio - 1.18) <= 0.02) return { costNet: cost, taxRateBps: 1800 };
  if (Math.abs(ratio - 1.0) <= 0.02) return { costNet: cost, taxRateBps: 0 };
  issues.push({
    row,
    level: "warning",
    message: `Relación costo/total costo inusual (${ratio.toFixed(2)}); se usó el costo tal cual.`,
    product: name || null,
  });
  return { costNet: cost, taxRateBps: 1800 };
}

function normalizeUnit(raw: string): { code: string; warning: string | null } {
  const normalized = raw
    .trim()
    .toUpperCase()
    .replace(/[._]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const known: Record<string, string> = {
    UNIDAD: "UNIDAD", UNIDADES: "UNIDAD", UNID: "UNIDAD", UND: "UNIDAD", UN: "UNIDAD",
    "SIN UNIDAD": "UNIDAD", SINUNIDAD: "UNIDAD",
    KILOGRAMO: "KG", KILOGRAMOS: "KG", KILO: "KG", KILOS: "KG", KG: "KG", KGS: "KG",
    LITRO: "LT", LITROS: "LT", LT: "LT", LTS: "LT",
    PAQUETE: "PAQUETE", PAQUETES: "PAQUETE", PACK: "PAQUETE", PQT: "PAQUETE",
    CAJA: "CAJA", CAJAS: "CAJA", BOX: "CAJA",
    DOCENA: "DOCENA", DOCENAS: "DOCENA",
    DISPLAY: "DISPLAY",
    SERVICIO: "SERVICIO", SERVICIOS: "SERVICIO",
  };
  const code = known[normalized] ?? "UNIDAD";
  const warning =
    code === "UNIDAD" &&
    !["UNIDAD", "UNIDADES", "UNID", "UND", "UN", "SIN UNIDAD", "SINUNIDAD", ""].includes(normalized)
      ? `Unidad no reconocida (${raw}); se usó UNIDAD. Revisar el producto.`
      : null;
  return { code, warning };
}

function parseConversionPrice(
  raw: string,
  name: string,
  row: number,
  issues: Issue[],
): { unitCode: string; price: number } | null {
  const clean = raw.trim();
  if (!clean) return null;
  const separator = clean.indexOf(":");
  if (separator < 0) {
    issues.push({ row, level: "warning", message: `Conversión con formato desconocido: ${JSON.stringify(clean)}.`, product: name || null });
    return null;
  }
  const prefix = clean.slice(0, separator).trim().toUpperCase();
  const price = parseNumberText(clean.slice(separator + 1));
  if (price === null || price <= 0) {
    issues.push({ row, level: "warning", message: `Precio de conversión inválido: ${JSON.stringify(clean)}.`, product: name || null });
    return null;
  }
  const map: Record<string, string> = {
    PAQUETE: "PAQUETE", PACK: "PAQUETE", PQT: "PAQUETE",
    CAJA: "CAJA", BOX: "CAJA",
    DOCENA: "DOCENA",
  };
  if (prefix === "UNIDAD" || prefix === "UNID") {
    issues.push({ row, level: "warning", message: `Conversión UNIDAD:${price} ignorada; revisar la presentación.`, product: name || null });
    return null;
  }
  const unitCode = map[prefix];
  if (!unitCode) {
    issues.push({ row, level: "warning", message: `Prefijo de conversión no reconocido (${prefix}); se ignoró.`, product: name || null });
    return null;
  }
  return { unitCode, price };
}

function parseStockRef(raw: string): number | null {
  const clean = raw.trim();
  if (!clean) return null;
  const separator = clean.indexOf(":");
  const valueText = separator >= 0 ? clean.slice(separator + 1).trim() : clean;
  return parseNumberText(valueText);
}

function deriveFactor(
  stockRaw: number,
  stockRef: number | null,
  packagePrice: number,
  unitPrice: number,
  isWeight: boolean,
): number {
  const fromRatio = (ratio: number): number => {
    if (ratio <= 0) return 1;
    if (isWeight) return Math.round(ratio * 1000) / 1000;
    return Math.max(1, Math.round(ratio));
  };
  if (stockRef !== null && stockRef !== 0 && stockRaw !== 0) {
    const ratio = stockRaw / stockRef;
    if (ratio > 0) return fromRatio(ratio);
  }
  if (unitPrice > 0 && packagePrice > 0) {
    const ratio = packagePrice / unitPrice;
    if (ratio > 0) return fromRatio(ratio);
  }
  return 1;
}

function formatFactor(factor: number): string {
  if (Math.abs(factor - Math.round(factor)) < 0.0001) return String(Math.round(factor));
  return factor.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

async function unitIdByCode(q: Queryable, code: string): Promise<string> {
  const row = await queryOne<any>(q, "SELECT id FROM units WHERE code = $1", [code]);
  if (!row) throw new Error(`No se encontró la unidad ${code}`);
  return row.id;
}

async function resolveCategory(
  q: Queryable,
  cache: Map<string, string | null>,
  parentName: string,
  childName: string,
): Promise<string | null> {
  const key = `${parentName}\n${childName}`;
  if (cache.has(key)) return cache.get(key) ?? null;
  let result: string | null = null;
  const findByName = async (name: string, parentId: string | null) => {
    if (parentId === null) {
      return queryOne<any>(
        q,
        "SELECT id FROM categories WHERE name ILIKE $1 AND parent_id IS NULL LIMIT 1",
        [name],
      );
    }
    return queryOne<any>(
      q,
      "SELECT id FROM categories WHERE name ILIKE $1 AND parent_id = $2 LIMIT 1",
      [name, parentId],
    );
  };
  if (parentName && childName) {
    let parent = await findByName(parentName, null);
    if (!parent) {
      const pid = newId();
      await q.query("INSERT INTO categories (id, parent_id, name) VALUES ($1,NULL,$2)", [pid, parentName]);
      parent = { id: pid };
    }
    const child = await findByName(childName, parent.id);
    if (child) {
      result = child.id;
    } else {
      result = newId();
      await q.query("INSERT INTO categories (id, parent_id, name) VALUES ($1,$2,$3)", [result, parent.id, childName]);
    }
  } else if (parentName) {
    const existing = await findByName(parentName, null);
    if (existing) {
      result = existing.id;
    } else {
      result = newId();
      await q.query("INSERT INTO categories (id, parent_id, name) VALUES ($1,NULL,$2)", [result, parentName]);
    }
  } else if (childName) {
    const existing = await queryOne<any>(
      q,
      "SELECT id FROM categories WHERE name ILIKE $1 ORDER BY parent_id IS NOT NULL DESC LIMIT 1",
      [childName],
    );
    if (existing) {
      result = existing.id;
    } else {
      result = newId();
      await q.query("INSERT INTO categories (id, parent_id, name) VALUES ($1,NULL,$2)", [result, childName]);
    }
  }
  cache.set(key, result);
  return result;
}

async function upsertPackageUnit(
  q: Queryable,
  productId: string,
  packageUnitId: string,
  name: string,
  factor: number,
  salePriceCents: number,
  costMicros: number,
): Promise<void> {
  const factorMilli = Math.round(factor * 1000);
  let existing = await queryOne<any>(
    q,
    "SELECT id FROM product_units WHERE product_id = $1 AND name = $2",
    [productId, name],
  );
  if (!existing) {
    existing = await queryOne<any>(
      q,
      `SELECT id FROM product_units
       WHERE product_id = $1 AND unit_id = $2 AND is_default = 0
       ORDER BY created_at, seq LIMIT 1`,
      [productId, packageUnitId],
    );
  }
  if (existing) {
    await q.query(
      "UPDATE product_units SET unit_id=$1, name=$2, factor_milli=$3, sale_price_cents=$4, cost_micros=$5 WHERE id=$6",
      [packageUnitId, name, factorMilli, salePriceCents, costMicros, existing.id],
    );
  } else {
    await q.query(
      `INSERT INTO product_units (id, product_id, unit_id, name, factor_milli, sale_price_cents, cost_micros, is_default)
       VALUES ($1,$2,$3,$4,$5,$6,$7,0)`,
      [newId(), productId, packageUnitId, name, factorMilli, salePriceCents, costMicros],
    );
  }
}

export async function importExcelBuffer(
  user: UserInfo,
  buffer: Buffer,
  fileName: string,
): Promise<ImportSummary> {
  requirePermission(user, "inventory.manage");
  const startedAt = Date.now();
  const fileHash = createHash("sha256").update(buffer).digest("hex");

  let rows: unknown[][];
  try {
    const workbook = XLSX.read(buffer, { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    if (!sheet) throw new Error("El libro no tiene hojas.");
    rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null }) as unknown[][];
  } catch (error) {
    throw new Error(
      `No se pudo leer el Excel: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (rows.length < 2) throw new Error("El Excel no tiene filas de productos.");

  const dataRows = rows.slice(1);
  const issues: Issue[] = [];
  let imported = 0;
  let updated = 0;
  let skipped = 0;
  let errorCount = 0;
  let warningCount = 0;

  const result = await withTx(async (client) => {
    const importId = newId();
    await client.query(
      "INSERT INTO imports (id, file_name, file_hash, status) VALUES ($1,$2,$3,'RUNNING')",
      [importId, fileName, fileHash],
    );

    const categoryCache = new Map<string, string | null>();
    const brandCache = new Map<string, string | null>();
    const seenCodes = new Set<string>();
    const storeIdRow = await queryOne<any>(client, "SELECT id FROM stores ORDER BY created_at LIMIT 1");
    const storeId = storeIdRow?.id ?? "store-main";
    const warehouseId = await defaultWarehouseId(client);

    const pushIssue = (level: string, row: number, product: string, message: string) => {
      issues.push({ row, level, message, product: product || null });
    };
    const recordRow = async (
      rowNumber: number,
      productName: string,
      barcode: string,
      status: string,
      message: string,
      raw: unknown[],
    ) => {
      await client.query(
        "INSERT INTO import_rows (import_id, row_number, product_name, barcode, status, message, raw_json) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [importId, rowNumber, productName, barcode, status, message, JSON.stringify({
          nombre: raw[COL.NOMBRE] ?? null,
          precio: raw[COL.PRECIO] ?? null,
          stock: raw[COL.STOCK] ?? null,
          costo: raw[COL.COSTO] ?? null,
          totalCosto: raw[COL.TOTAL_COSTO] ?? null,
          conversion: raw[COL.CONVERSION] ?? null,
          unidad: raw[COL.UNIDAD] ?? null,
        })],
      );
    };

    for (let index = 0; index < dataRows.length; index += 1) {
      const row = dataRows[index] as unknown[];
      const rowNumber = index + 2;
      const name = cellText(row[COL.NOMBRE]);
      const primaryRaw = cleanCode(cellText(row[COL.CODIGO]));
      const internalRaw = cleanCode(cellText(row[COL.COD_BARRAS]));
      const alternateRaw = splitCodes(cellText(row[COL.OTROS]));

      if (!name) {
        pushIssue("error", rowNumber, "", "La fila no tiene nombre de producto.");
        skipped += 1;
        errorCount += 1;
        await recordRow(rowNumber, "", primaryRaw, "error", "Nombre vacío", row);
        continue;
      }

      const salePrice = cellNumber(row[COL.PRECIO]) ?? 0;
      if (salePrice <= 0) {
        pushIssue("error", rowNumber, name, "El precio de venta debe ser mayor que cero.");
        skipped += 1;
        errorCount += 1;
        await recordRow(rowNumber, name, primaryRaw, "error", "Precio inválido", row);
        continue;
      }

      const notes: string[] = [];
      let reviewRequired = false;

      const stockRaw = cellNumber(row[COL.STOCK]) ?? 0;
      let stockMilli = Math.round(stockRaw * 1000);
      if (stockMilli < 0) {
        notes.push(`Stock negativo corregido a 0 (Excel: ${stockRaw})`);
        reviewRequired = true;
        pushIssue("warning", rowNumber, name, `Stock negativo (${stockRaw}); se cargó en 0.`);
        stockMilli = 0;
      }

      const costRaw = cellNumber(row[COL.COSTO]) ?? 0;
      const totalCostRaw = cellNumber(row[COL.TOTAL_COSTO]) ?? 0;
      const { costNet, taxRateBps } = normalizeCost(costRaw, totalCostRaw, name, rowNumber, issues);
      if (costNet < 0) {
        pushIssue("error", rowNumber, name, "El costo no puede ser negativo.");
        skipped += 1;
        errorCount += 1;
        await recordRow(rowNumber, name, primaryRaw, "error", "Costo inválido", row);
        continue;
      }
      if (costNet > 0 && salePrice < costNet) {
        notes.push("Precio menor al costo");
        reviewRequired = true;
        pushIssue(
          "warning",
          rowNumber,
          name,
          `Precio de venta (${salePrice.toFixed(2)}) menor que el costo neto (${costNet.toFixed(4)}).`,
        );
      }

      const { code: unitCode, warning: unitWarning } = normalizeUnit(cellText(row[COL.UNIDAD]));
      if (unitWarning) {
        notes.push(unitWarning);
        reviewRequired = true;
        pushIssue("warning", rowNumber, name, unitWarning);
      }
      const baseUnitId = await unitIdByCode(client, unitCode);

      const categoryName = cellText(row[COL.CATEGORIA]);
      const subcategoryName = cellText(row[COL.SUBCATEGORIA]);
      const categoryId = await resolveCategory(client, categoryCache, categoryName, subcategoryName);

      let brandId: string | null = null;
      const brandName = cellText(row[COL.MARCA]);
      if (brandName) {
        const cacheKey = brandName.toLowerCase();
        if (brandCache.has(cacheKey)) {
          brandId = brandCache.get(cacheKey) ?? null;
        } else {
          const existingBrand = await queryOne<any>(client, "SELECT id FROM brands WHERE name ILIKE $1 LIMIT 1", [brandName]);
          if (existingBrand) {
            brandId = existingBrand.id;
          } else {
            brandId = newId();
            await client.query("INSERT INTO brands (id, name) VALUES ($1,$2)", [brandId, brandName]);
          }
          brandCache.set(cacheKey, brandId);
        }
      }

      const minStockMilli = Math.round(Math.max(0, cellNumber(row[COL.STOCK_MIN]) ?? 0) * 1000);
      const maxStockMilli = Math.round(Math.max(0, cellNumber(row[COL.STOCK_MAX]) ?? 0) * 1000);
      const salePriceCents = Math.round(salePrice * 100);
      const costMicros = Math.round(costNet * 1_000_000);

      const sku = primaryRaw || `P${String(rowNumber).padStart(6, "0")}`;
      const primaryCode = internalRaw || alternateRaw[0] || "";
      let duplicateCode = false;
      if (primaryCode) {
        if (seenCodes.has(primaryCode)) duplicateCode = true;
        seenCodes.add(primaryCode);
      }
      if (duplicateCode) {
        notes.push("Código de barras duplicado en el archivo");
        reviewRequired = true;
        pushIssue("warning", rowNumber, name, `Código de barras duplicado en el archivo: ${primaryCode}.`);
      }

      const conversion = parseConversionPrice(cellText(row[COL.CONVERSION]), name, rowNumber, issues);

      // Producto existente por SKU; si no, por código de barras; si no, por nombre+marca.
      let productId: string | null = null;
      let isNew = false;
      const bySku = await queryOne<any>(client, "SELECT id FROM products WHERE sku = $1 AND deleted_at IS NULL", [sku]);
      if (bySku) {
        productId = bySku.id;
      } else if (primaryCode) {
        const byBarcode = await queryOne<any>(
          client,
          "SELECT product_id FROM barcodes WHERE code = $1 LIMIT 1",
          [primaryCode],
        );
        productId = byBarcode?.product_id ?? null;
      }
      if (!productId) {
        const byName = await queryOne<any>(
          client,
          `SELECT id FROM products
           WHERE deleted_at IS NULL AND name ILIKE $1
             AND (brand_id IS NOT DISTINCT FROM $2)
           ORDER BY created_at LIMIT 1`,
          [name, brandId],
        );
        productId = byName?.id ?? null;
      }

      const description = cellText(row[COL.DESCRIPCION]) || null;
      const reviewNotes = notes.length ? notes.join("; ") : null;

      if (productId) {
        await client.query(
          `UPDATE products SET name=$1, description=$2, category_id=$3, brand_id=$4,
              base_unit_id=$5, tax_rate_bps=$6, min_stock_milli=$7, max_stock_milli=$8,
              review_required=$9, review_notes=$10, updated_at=now()
           WHERE id=$11`,
          [
            name, description, categoryId, brandId, baseUnitId, taxRateBps,
            minStockMilli, maxStockMilli, reviewRequired ? 1 : 0, reviewNotes, productId,
          ],
        );
        const defaultUnit = await queryOne<any>(
          client,
          "SELECT id FROM product_units WHERE product_id = $1 AND is_default = 1",
          [productId],
        );
        if (defaultUnit) {
          await client.query(
            "UPDATE product_units SET unit_id=$1, name=$2, factor_milli=1000, sale_price_cents=$3, cost_micros=$4 WHERE id=$5",
            [baseUnitId, unitCode, salePriceCents, costMicros, defaultUnit.id],
          );
        } else {
          await client.query(
            `INSERT INTO product_units (id, product_id, unit_id, name, factor_milli, sale_price_cents, cost_micros, is_default)
             VALUES ($1,$2,$3,$4,1000,$5,$6,1)`,
            [newId(), productId, baseUnitId, unitCode, salePriceCents, costMicros],
          );
        }
        updated += 1;
      } else {
        productId = newId();
        isNew = true;
        await client.query(
          `INSERT INTO products
           (id, sku, name, description, category_id, brand_id, base_unit_id, tax_rate_bps,
            min_stock_milli, max_stock_milli, review_required, review_notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            productId, sku, name, description, categoryId, brandId, baseUnitId, taxRateBps,
            minStockMilli, maxStockMilli, reviewRequired ? 1 : 0, reviewNotes,
          ],
        );
        await client.query(
          `INSERT INTO product_units (id, product_id, unit_id, name, factor_milli, sale_price_cents, cost_micros, is_default)
           VALUES ($1,$2,$3,$4,1000,$5,$6,1)`,
          [newId(), productId, baseUnitId, unitCode, salePriceCents, costMicros],
        );
        imported += 1;
      }

      // Códigos de barras (principal + alternativos), sin pisar los de otro producto.
      const allCodes = [...new Set([primaryCode, ...alternateRaw].filter(Boolean))];
      for (let codeIndex = 0; codeIndex < allCodes.length; codeIndex += 1) {
        const code = allCodes[codeIndex];
        if (duplicateCode && code === primaryCode) continue;
        const existingCode = await queryOne<any>(client, "SELECT product_id FROM barcodes WHERE code = $1", [code]);
        if (existingCode && existingCode.product_id !== productId) continue;
        if (!existingCode) {
          await client.query(
            "INSERT INTO barcodes (id, product_id, code, kind, is_primary) VALUES ($1,$2,$3,'EAN',$4)",
            [newId(), productId, code, codeIndex === 0 ? 1 : 0],
          );
        }
      }

      // Presentación: precio tal cual (col. 16); factor desde stock ref (col. 17).
      if (conversion) {
        const stockRef = parseStockRef(cellText(row[COL.STOCK_REF]));
        const factor = deriveFactor(stockRaw, stockRef, conversion.price, salePrice, unitCode === "KG" || unitCode === "LT");
        const packageUnitId = await unitIdByCode(client, conversion.unitCode);
        if (factor > 1) {
          await upsertPackageUnit(
            client,
            productId,
            packageUnitId,
            `${conversion.unitCode} x${formatFactor(factor)}`,
            factor,
            Math.round(conversion.price * 100),
            Math.round(costMicros * factor),
          );
        } else {
          await client.query(
            `DELETE FROM product_units
             WHERE product_id = $1 AND unit_id = $2 AND is_default = 0
               AND NOT EXISTS (SELECT 1 FROM sale_items si WHERE si.product_unit_id = product_units.id)`,
            [productId, packageUnitId],
          );
          pushIssue(
            "warning",
            rowNumber,
            name,
            `No se pudo determinar las unidades por paquete (precio S/ ${conversion.price.toFixed(2)}); presentación ignorada.`,
          );
        }
      }

      if (isNew && stockMilli > 0) {
        await client.query(
          `INSERT INTO stock_balances (product_id, warehouse_id, qty_milli)
           VALUES ($1,$2,$3)
           ON CONFLICT (product_id, warehouse_id) DO UPDATE SET qty_milli = EXCLUDED.qty_milli, updated_at = now()`,
          [productId, warehouseId, stockMilli],
        );
        await client.query(
          `INSERT INTO inventory_movements
           (id, store_id, warehouse_id, product_id, product_unit_id, movement_type, qty_milli,
            unit_cost_micros, reference_type, reference_id, notes, created_by)
           VALUES ($1,$2,$3,$4,NULL,'INITIAL_STOCK',$5,$6,'IMPORT',$7,$8,$9)`,
          [
            newId(), storeId, warehouseId, productId, stockMilli, costMicros,
            importId, "Stock inicial desde Excel", user.id,
          ],
        );
      }

      await recordRow(rowNumber, name, primaryCode, isNew ? "imported" : "updated", "", row);
    }

    warningCount = issues.filter((issue) => issue.level === "warning").length;
    const durationMs = Date.now() - startedAt;
    const valueRow = await queryOne<any>(
      client,
      `SELECT COALESCE(SUM(sb.qty_milli * pu.cost_micros / 1000),0) AS value
       FROM stock_balances sb
       JOIN product_units pu ON pu.product_id = sb.product_id AND pu.is_default = 1
       WHERE sb.warehouse_id = $1`,
      [warehouseId],
    );
    await client.query(
      `UPDATE imports SET total_rows=$1, imported_count=$2, updated_count=$3, skipped_count=$4,
          error_count=$5, warning_count=$6, status='COMPLETED', duration_ms=$7,
          finished_at=now()
       WHERE id=$8`,
      [
        dataRows.length, imported, updated, skipped, errorCount,
        warningCount, durationMs, importId,
      ],
    );
    await audit(client, user.id, "EXCEL_IMPORTED", "import", importId, {
      fileName, imported, updated, skipped,
    });
    return {
      importId,
      inventoryValueCents: Math.trunc(Number(valueRow?.value ?? 0) / 10_000),
    };
  });

  return {
    importId: result.importId,
    fileName,
    fileHash,
    totalRows: dataRows.length,
    imported,
    updated,
    skipped,
    errorCount: issues.filter((issue) => issue.level === "error").length,
    warningCount: issues.filter((issue) => issue.level === "warning").length,
    issues,
    durationMs: Date.now() - startedAt,
    inventoryValueCents: result.inventoryValueCents,
  } satisfies ImportSummary;
}
