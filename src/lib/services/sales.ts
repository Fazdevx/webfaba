import {
  audit,
  defaultStoreId,
  defaultWarehouseId,
  getPool,
  getSetting,
  newId,
  query,
  queryOne,
  withTx,
  type Queryable,
} from "../db";
import { hasPermission, requirePermission, verifySupervisorPin } from "../auth";
import type { UserInfo } from "../../types";
import type {
  CashSessionDetail,
  CashSessionRow,
  CreateSaleInput,
  PosDraftDetail,
  PosDraftInput,
  PosDraftRow,
  PosProduct,
  SaleDetail,
  SalePage,
  SaleResult,
} from "../../types";

const PAYMENT_METHODS = ["EFECTIVO", "YAPE", "PLIN", "TARJETA", "TRANSFERENCIA", "FIADO"];

function money(cents: number): string {
  return `S/ ${(cents / 100).toFixed(2)}`;
}

async function settingValue(q: Queryable, key: string, fallback: string): Promise<string> {
  const value = await getSetting(q, key);
  return value.trim() ? value.trim() : fallback;
}

export async function customerCreditBalance(
  q: Queryable,
  customerId: string,
): Promise<number> {
  const fiado = await queryOne<any>(
    q,
    `SELECT COALESCE(SUM(sp.amount_cents),0) AS total
     FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
     WHERE s.customer_id = $1 AND s.status = 'COMPLETED' AND sp.method = 'FIADO'`,
    [customerId],
  );
  const paid = await queryOne<any>(
    q,
    "SELECT COALESCE(SUM(amount_cents),0) AS total FROM credit_payments WHERE customer_id = $1",
    [customerId],
  );
  return Number(fiado?.total ?? 0) - Number(paid?.total ?? 0);
}

// --------------------------------------------------------------- catálogo POS

export async function loadPosProduct(
  q: Queryable,
  user: UserInfo,
  productId: string,
  warehouseId: string,
): Promise<PosProduct | null> {
  const row = await queryOne<any>(
    q,
    `SELECT p.id AS id, p.sku AS sku, p.name AS name, u.code AS unit,
            COALESCE(sb.qty_milli,0) AS qty, p.tax_rate_bps AS tax,
            p.review_required AS review, p.expires_at AS expires,
            (SELECT code FROM barcodes WHERE product_id = p.id AND is_primary = 1 ORDER BY created_at LIMIT 1) AS barcode
     FROM products p
     JOIN units u ON u.id = p.base_unit_id
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $2
     WHERE p.id = $1 AND p.deleted_at IS NULL AND p.is_active = 1`,
    [productId, warehouseId],
  );
  if (!row) return null;
  const unitRows = await query<any>(
    q,
    `SELECT pu.id, pu.name, pu.factor_milli,
            CASE WHEN pu.sale_price_cents > 0 THEN pu.sale_price_cents
                 ELSE CAST(ROUND(base.sale_price_cents * pu.factor_milli / 1000.0) AS BIGINT)
            END AS price,
            pu.cost_micros, pu.is_default
     FROM product_units pu
     JOIN product_units base ON base.product_id = pu.product_id AND base.is_default = 1
     WHERE pu.product_id = $1
     ORDER BY pu.is_default DESC, pu.factor_milli ASC`,
    [row.id],
  );
  const canSeeStock =
    hasPermission(user, "inventory.manage") || hasPermission(user, "reports.view");
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    barcode: row.barcode,
    unit: row.unit,
    stockMilli: canSeeStock ? Number(row.qty) : 0,
    taxRateBps: Number(row.tax),
    reviewRequired: Number(row.review) !== 0,
    expiresAt: row.expires ? String(row.expires).slice(0, 10) : null,
    units: unitRows.map((u) => ({
      id: u.id,
      name: u.name,
      factorMilli: Number(u.factor_milli),
      priceCents: Number(u.price),
      costMicros: Number(u.cost_micros),
      isDefault: Number(u.is_default) !== 0,
    })),
  };
}

export async function searchPosProducts(
  q: Queryable,
  user: UserInfo,
  queryText: string | null,
  limitArg: number | null,
): Promise<PosProduct[]> {
  requirePermission(user, "sales.create");
  const warehouseId = await defaultWarehouseId(q);
  const search = (queryText ?? "").trim();
  const like = `%${search}%`;
  const limit = Math.min(60, Math.max(1, limitArg ?? 24));
  const rows = await query<{ id: string }>(
    q,
    `SELECT p.id FROM products p
     WHERE p.deleted_at IS NULL AND p.is_active = 1
       AND ($1 = '' OR p.name ILIKE $2 OR p.sku ILIKE $2
            OR EXISTS (SELECT 1 FROM barcodes b WHERE b.product_id = p.id AND b.code ILIKE $2))
     ORDER BY p.name LIMIT $3`,
    [search, like, limit],
  );
  const products: PosProduct[] = [];
  for (const row of rows) {
    const product = await loadPosProduct(q, user, row.id, warehouseId);
    if (product) products.push(product);
  }
  return products;
}

export async function findPosProductByBarcode(
  q: Queryable,
  user: UserInfo,
  barcodeText: string,
): Promise<PosProduct | null> {
  requirePermission(user, "sales.create");
  const code = barcodeText.trim();
  if (!code) return null;
  const warehouseId = await defaultWarehouseId(q);
  const row = await queryOne<{ product_id: string }>(
    q,
    "SELECT product_id FROM barcodes WHERE code = $1 LIMIT 1",
    [code],
  );
  if (!row) return null;
  return loadPosProduct(q, user, row.product_id, warehouseId);
}

// --------------------------------------------------------------- ventas

interface SaleLine {
  productId: string;
  productUnitId: string;
  description: string;
  qtyMilli: number;
  factorMilli: number;
  unitPriceCents: number;
  baseCostMicros: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  baseQtyMilli: number;
}

export async function openSessionIdFor(q: Queryable, userId?: string): Promise<string | null> {
  const row = userId
    ? await queryOne<any>(
        q,
        `SELECT id FROM cash_sessions WHERE status = 'OPEN'
         ORDER BY (user_id = $1) DESC, opened_at DESC LIMIT 1`,
        [userId],
      )
    : await queryOne<any>(
        q,
        "SELECT id FROM cash_sessions WHERE status = 'OPEN' ORDER BY opened_at DESC LIMIT 1",
      );
  return row?.id ?? null;
}

export async function cashExpected(q: Queryable, sessionId: string): Promise<number> {
  const opening = await queryOne<any>(q, "SELECT opening_cents FROM cash_sessions WHERE id = $1", [sessionId]);
  const cashSales = await queryOne<any>(
    q,
    `SELECT COALESCE(SUM(sp.amount_cents),0) AS total
     FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
     WHERE s.cash_session_id = $1 AND s.status = 'COMPLETED' AND sp.method = 'EFECTIVO'`,
    [sessionId],
  );
  const cashIn = await queryOne<any>(
    q,
    "SELECT COALESCE(SUM(amount_cents),0) AS total FROM cash_movements WHERE cash_session_id = $1 AND movement_type = 'IN'",
    [sessionId],
  );
  const cashOut = await queryOne<any>(
    q,
    "SELECT COALESCE(SUM(amount_cents),0) AS total FROM cash_movements WHERE cash_session_id = $1 AND movement_type = 'OUT'",
    [sessionId],
  );
  return (
    Number(opening?.opening_cents ?? 0) +
    Number(cashSales?.total ?? 0) +
    Number(cashIn?.total ?? 0) -
    Number(cashOut?.total ?? 0)
  );
}

export async function createSale(
  user: UserInfo,
  input: CreateSaleInput,
): Promise<SaleResult> {
  requirePermission(user, "sales.create");
  if (!input.items?.length) throw new Error("El carrito está vacío.");
  if (!input.payments?.length) throw new Error("Agrega al menos un medio de pago.");

  return withTx(async (client) => {
    const warehouseId = await defaultWarehouseId(client);
    const storeId = await defaultStoreId(client);
    const sessionId = await openSessionIdFor(client, user.id);
    if (!sessionId) throw new Error("Abre la caja antes de registrar una venta.");

    const docTypeRaw = (input.docType ?? "TICKET").toUpperCase();
    const docType = docTypeRaw === "BOLETA" ? "BOLETA" : docTypeRaw === "FACTURA" ? "FACTURA" : "TICKET";
    let series = "T001";
    if (docType === "BOLETA") series = await settingValue(client, "sunat.series_boleta", "B001");
    if (docType === "FACTURA") series = await settingValue(client, "sunat.series_factura", "F001");

    const lines: SaleLine[] = [];
    let subtotalCents = 0;
    let taxCents = 0;
    let totalCents = 0;

    for (const item of input.items) {
      if (item.qtyMilli <= 0) throw new Error("La cantidad de cada producto debe ser mayor que cero.");
      const row = await queryOne<any>(
        client,
        `SELECT pu.product_id, pu.name AS presentation, pu.factor_milli, pu.sale_price_cents,
                p.name AS product_name, p.tax_rate_bps, base.cost_micros AS base_cost
         FROM product_units pu
         JOIN products p ON p.id = pu.product_id
         JOIN product_units base ON base.product_id = p.id AND base.is_default = 1
         WHERE pu.id = $1 AND p.deleted_at IS NULL AND p.is_active = 1`,
        [item.productUnitId],
      );
      if (!row) throw new Error("Uno de los productos ya no está disponible.");
      const unitPriceCents = Number(row.sale_price_cents);
      if (unitPriceCents <= 0) throw new Error(`El producto «${row.product_name}» no tiene precio de venta.`);
      const discountCents = item.discountCents ?? 0;
      if (discountCents < 0) throw new Error("El descuento no puede ser negativo.");
      const gross = Math.round((unitPriceCents * item.qtyMilli) / 1000);
      if (discountCents > gross) {
        throw new Error(`El descuento de «${row.product_name}» supera el importe de la línea.`);
      }
      const lineTotal = gross - discountCents;
      const taxRateBps = Number(row.tax_rate_bps);
      const lineTax =
        taxRateBps > 0
          ? Math.min(lineTotal, Math.round((lineTotal * taxRateBps) / (10_000 + taxRateBps)))
          : 0;
      const factorMilli = Number(row.factor_milli);
      const description =
        factorMilli > 1000 ? `${row.product_name} (${row.presentation})` : row.product_name;
      const baseQtyMilli = Math.trunc((item.qtyMilli * factorMilli) / 1000);
      if (baseQtyMilli <= 0) throw new Error(`La cantidad de «${row.product_name}» es demasiado pequeña.`);
      subtotalCents += lineTotal - lineTax;
      taxCents += lineTax;
      totalCents += lineTotal;
      lines.push({
        productId: row.product_id,
        productUnitId: item.productUnitId,
        description,
        qtyMilli: item.qtyMilli,
        factorMilli,
        unitPriceCents,
        baseCostMicros: Number(row.base_cost),
        discountCents,
        taxCents: lineTax,
        totalCents: lineTotal,
        baseQtyMilli,
      });
    }

    if (totalCents <= 0) throw new Error("El total de la venta debe ser mayor que cero.");

    let paidCents = 0;
    const payments: Array<{ method: string; amountCents: number; reference: string | null }> = [];
    for (const payment of input.payments) {
      const method = payment.method.trim().toUpperCase();
      if (!PAYMENT_METHODS.includes(method)) {
        throw new Error(`Medio de pago no válido: ${payment.method}.`);
      }
      if (payment.amountCents <= 0) {
        throw new Error("Cada medio de pago debe tener un monto mayor que cero.");
      }
      paidCents += payment.amountCents;
      payments.push({
        method,
        amountCents: payment.amountCents,
        reference: payment.reference?.trim() ? payment.reference.trim() : null,
      });
    }
    if (paidCents !== totalCents) {
      throw new Error(`Los pagos (${money(paidCents)}) no coinciden con el total (${money(totalCents)}).`);
    }

    const fiadoCents = payments
      .filter((p) => p.method === "FIADO")
      .reduce((sum, p) => sum + p.amountCents, 0);
    if (fiadoCents > 0 && docType === "FACTURA") {
      const doc = (input.customerDoc ?? "").trim();
      if (doc.length !== 11) {
        throw new Error("Para emitir una factura al fiado se requiere el RUC (11 dígitos) del cliente.");
      }
    }

    const customerName = (input.customerName ?? "").trim() || null;
    if (fiadoCents > 0 && !customerName) {
      throw new Error("Para vender al fiado indica el nombre del cliente.");
    }
    const taxId = (input.customerDoc ?? "").trim() || null;
    const phone = (input.customerPhone ?? "").trim() || null;
    const email = (input.customerEmail ?? "").trim() || null;
    const address = (input.customerAddress ?? "").trim() || null;

    let customerId: string | null = null;
    if (customerName) {
      let existing: any = null;
      if (taxId) {
        existing = await queryOne<any>(
          client,
          "SELECT id, credit_limit_cents FROM customers WHERE tax_id = $1 ORDER BY created_at LIMIT 1",
          [taxId],
        );
      } else if (phone) {
        existing = await queryOne<any>(
          client,
          "SELECT id, credit_limit_cents FROM customers WHERE name ILIKE $1 AND phone = $2 ORDER BY created_at LIMIT 1",
          [customerName, phone],
        );
      } else if (fiadoCents > 0) {
        existing = await queryOne<any>(
          client,
          "SELECT id, credit_limit_cents FROM customers WHERE name ILIKE $1 ORDER BY created_at LIMIT 1",
          [customerName],
        );
      }
      if (existing) {
        const creditLimit = Number(existing.credit_limit_cents);
        if (creditLimit > 0 && fiadoCents > 0) {
          const balance = await customerCreditBalance(client, existing.id);
          if (balance + fiadoCents > creditLimit) {
            throw new Error(
              `El fiado de ${money(fiadoCents)} supera el crédito del cliente (límite ${money(creditLimit)}).`,
            );
          }
        }
        await client.query(
          `UPDATE customers SET
             tax_id = COALESCE(NULLIF($1,''), tax_id),
             phone = COALESCE(NULLIF($2,''), phone),
             email = COALESCE(NULLIF($3,''), email),
             address = COALESCE(NULLIF($4,''), address),
             updated_at = now()
           WHERE id = $5`,
          [taxId ?? "", phone ?? "", email ?? "", address ?? "", existing.id],
        );
        customerId = existing.id;
      } else {
        customerId = newId();
        await client.query(
          `INSERT INTO customers (id, name, tax_id, phone, email, address)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [customerId, customerName, taxId, phone, email, address],
        );
      }
    }

    const lastNumberRow = await queryOne<any>(
      client,
      "SELECT COALESCE(MAX(CAST(substring(number FROM position('-' IN number) + 1) AS INTEGER)), 0) AS maxnum FROM sales WHERE series = $1",
      [series],
    );
    const number = `${series}-${String(Number(lastNumberRow?.maxnum ?? 0) + 1).padStart(6, "0")}`;
    const saleId = newId();

    await client.query(
      `INSERT INTO sales
       (id, store_id, warehouse_id, cash_session_id, customer_id, user_id, number, series,
        doc_type, status, currency, subtotal_cents, tax_cents, discount_cents, total_cents,
        paid_cents, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'COMPLETED','PEN',$10,$11,$12,$13,$14,$15)`,
      [
        saleId, storeId, warehouseId, sessionId, customerId, user.id, number, series,
        docType, subtotalCents, taxCents,
        input.items.reduce((sum, item) => sum + (item.discountCents ?? 0), 0),
        totalCents, paidCents, (input.notes ?? "").trim() || null,
      ],
    );

    for (const line of lines) {
      await client.query(
        `INSERT INTO sale_items
         (id, sale_id, product_id, product_unit_id, description, qty_milli, factor_milli,
          unit_price_cents, cost_micros, discount_cents, tax_cents, total_cents)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          newId(), saleId, line.productId, line.productUnitId, line.description,
          line.qtyMilli, line.factorMilli, line.unitPriceCents, line.baseCostMicros,
          line.discountCents, line.taxCents, line.totalCents,
        ],
      );
      await client.query(
        `INSERT INTO stock_balances (product_id, warehouse_id, qty_milli, updated_at)
         VALUES ($1,$2,0,now())
         ON CONFLICT (product_id, warehouse_id) DO NOTHING`,
        [line.productId, warehouseId],
      );
      await client.query(
        "UPDATE stock_balances SET qty_milli = qty_milli - $1, updated_at = now() WHERE product_id = $2 AND warehouse_id = $3",
        [line.baseQtyMilli, line.productId, warehouseId],
      );
      await client.query(
        `INSERT INTO inventory_movements
         (id, store_id, warehouse_id, product_id, product_unit_id, movement_type, qty_milli,
          unit_cost_micros, reference_type, reference_id, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,'SALE',$6,$7,'SALE',$8,$9,$10)`,
        [
          newId(), storeId, warehouseId, line.productId, line.productUnitId,
          -line.baseQtyMilli, line.baseCostMicros, saleId, `Venta ${number}`, user.id,
        ],
      );
    }

    for (const payment of payments) {
      await client.query(
        "INSERT INTO sale_payments (id, sale_id, method, amount_cents, reference) VALUES ($1,$2,$3,$4,$5)",
        [newId(), saleId, payment.method, payment.amountCents, payment.reference],
      );
    }

    if (docType === "BOLETA" || docType === "FACTURA") {
      const payload = {
        docType,
        series,
        number,
        currency: "PEN",
        subtotalCents,
        taxCents,
        totalCents,
        customerName,
        customerDoc: input.customerDoc ?? null,
        lines: lines.map((line) => ({
          description: line.description,
          qtyMilli: line.qtyMilli,
          factorMilli: line.factorMilli,
          unitPriceCents: line.unitPriceCents,
          discountCents: line.discountCents,
          taxCents: line.taxCents,
          totalCents: line.totalCents,
        })),
        payments: payments.map((p) => ({ method: p.method, amountCents: p.amountCents })),
      };
      await client.query(
        `INSERT INTO sunat_documents
         (id, sale_id, doc_type, series, number, status, payload_json)
         VALUES ($1,$2,$3,$4,$5,'QUEUED',$6)`,
        [newId(), saleId, docType, series, number, JSON.stringify(payload)],
      );
    }

    const expected = await cashExpected(client, sessionId);
    await client.query("UPDATE cash_sessions SET expected_cents = $1 WHERE id = $2", [expected, sessionId]);
    await audit(client, user.id, "SALE_CREATED", "sale", saleId, {
      number, totalCents, payments: paidCents,
    });

    return {
      id: saleId,
      number,
      docType,
      subtotalCents,
      taxCents,
      totalCents,
      paidCents,
      itemCount: lines.length,
      createdAt: new Date().toISOString(),
    } satisfies SaleResult;
  });
}

export async function listSales(
  q: Queryable,
  user: UserInfo,
  scopeArg: string | null,
  statusArg: string | null,
  queryArg: string | null,
  limitArg: number | null,
  offsetArg: number | null,
): Promise<SalePage> {
  requirePermission(user, "sales.create");
  const scope = scopeArg ?? "today";
  const status = statusArg ?? "";
  const search = (queryArg ?? "").trim();
  const like = `%${search}%`;
  const limit = Math.min(200, Math.max(1, limitArg ?? 30));
  const offset = Math.max(0, offsetArg ?? 0);

  const filters = `WHERE ($1 = 'all' OR s.created_at::date = current_date)
                    AND ($2 = '' OR s.status = $2)
                    AND ($3 = '' OR s.number ILIKE $4)`;
  const totalRow = await queryOne<any>(
    q,
    `SELECT COUNT(*) AS count FROM sales s ${filters}`,
    [scope, status, search, like],
  );
  const rows = await query<any>(
    q,
    `SELECT s.id, s.number, s.series, s.doc_type, s.status, s.subtotal_cents,
            s.tax_cents, s.total_cents, s.created_at, s.cash_session_id,
            (SELECT COUNT(*) FROM sale_items si WHERE si.sale_id = s.id) AS item_count,
            (SELECT string_agg(DISTINCT sp.method, ',') FROM sale_payments sp WHERE sp.sale_id = s.id) AS methods,
            u.full_name AS cashier
     FROM sales s
     LEFT JOIN users u ON u.id = s.user_id
     ${filters}
     ORDER BY s.created_at DESC
     LIMIT $5 OFFSET $6`,
    [scope, status, search, like, limit, offset],
  );
  return {
    items: rows.map((row) => ({
      id: row.id,
      number: row.number,
      series: row.series,
      docType: row.doc_type,
      status: row.status,
      subtotalCents: Number(row.subtotal_cents),
      taxCents: Number(row.tax_cents),
      totalCents: Number(row.total_cents),
      createdAt: new Date(row.created_at).toISOString(),
      cashSessionId: row.cash_session_id,
      itemCount: Number(row.item_count),
      methods: row.methods,
      cashier: row.cashier,
    })),
    total: Number(totalRow?.count ?? 0),
    limit,
    offset,
  };
}

export async function loadSaleDetail(q: Queryable, saleId: string): Promise<SaleDetail> {
  const row = await queryOne<any>(
    q,
    `SELECT s.id, s.number, s.series, s.doc_type, s.status, s.subtotal_cents,
            s.tax_cents, s.discount_cents, s.total_cents, s.paid_cents, s.notes,
            s.created_at, s.cancelled_at, s.cancel_reason, u.full_name AS cashier,
            c.name AS customer_name, c.tax_id AS customer_doc, s.cash_session_id
     FROM sales s
     LEFT JOIN users u ON u.id = s.user_id
     LEFT JOIN customers c ON c.id = s.customer_id
     WHERE s.id = $1`,
    [saleId],
  );
  if (!row) throw new Error("La venta no existe.");
  const items = await query<any>(
    q,
    `SELECT si.description, pu.name AS presentation, si.qty_milli, si.factor_milli,
            si.unit_price_cents, si.discount_cents, si.tax_cents, si.total_cents
     FROM sale_items si
     LEFT JOIN product_units pu ON pu.id = si.product_unit_id
     WHERE si.sale_id = $1 ORDER BY si.seq`,
    [saleId],
  );
  const payments = await query<any>(
    q,
    "SELECT method, amount_cents, reference FROM sale_payments WHERE sale_id = $1 ORDER BY seq",
    [saleId],
  );
  return {
    id: row.id,
    number: row.number,
    series: row.series,
    docType: row.doc_type,
    status: row.status,
    subtotalCents: Number(row.subtotal_cents),
    taxCents: Number(row.tax_cents),
    discountCents: Number(row.discount_cents),
    totalCents: Number(row.total_cents),
    paidCents: Number(row.paid_cents),
    notes: row.notes,
    createdAt: new Date(row.created_at).toISOString(),
    cancelledAt: row.cancelled_at ? new Date(row.cancelled_at).toISOString() : null,
    cancelReason: row.cancel_reason,
    cashier: row.cashier,
    customerName: row.customer_name,
    customerDoc: row.customer_doc,
    cashSessionId: row.cash_session_id,
    items: items.map((item) => ({
      description: item.description,
      presentation: item.presentation,
      qtyMilli: Number(item.qty_milli),
      factorMilli: Number(item.factor_milli),
      unitPriceCents: Number(item.unit_price_cents),
      discountCents: Number(item.discount_cents),
      taxCents: Number(item.tax_cents),
      totalCents: Number(item.total_cents),
    })),
    payments: payments.map((p) => ({
      method: p.method,
      amountCents: Number(p.amount_cents),
      reference: p.reference,
    })),
  };
}

export async function getSaleDetail(
  q: Queryable,
  user: UserInfo,
  saleId: string,
): Promise<SaleDetail> {
  requirePermission(user, "sales.create");
  return loadSaleDetail(q, saleId);
}

export async function cancelSale(
  user: UserInfo,
  saleId: string,
  reasonText: string,
  supervisorPin?: string | null,
): Promise<SaleDetail> {
  const reason = reasonText.trim();
  if (!reason) throw new Error("Indica el motivo de la anulación.");
  let authorizedBy: string | null = null;
  if (!hasPermission(user, "sales.void")) {
    const pin = (supervisorPin ?? "").trim();
    if (!pin) {
      throw new Error(
        "Tu usuario no tiene el permiso «sales.void» para esta operación. Un supervisor puede autorizar la anulación con su PIN.",
      );
    }
    const supervisor = await verifySupervisorPin(getPool(), pin);
    if (!supervisor) {
      throw new Error("Tu usuario no tiene el permiso «sales.void» para esta operación. El PIN de supervisor no es válido.");
    }
    authorizedBy = supervisor.fullName;
  }

  await withTx(async (client) => {
    const sale = await queryOne<any>(
      client,
      "SELECT status, cash_session_id, total_cents, doc_type, series, number FROM sales WHERE id = $1",
      [saleId],
    );
    if (!sale) throw new Error("La venta no existe.");
    if (sale.status !== "COMPLETED") throw new Error("Solo se pueden anular ventas completadas.");
    if (sale.cash_session_id) {
      const session = await queryOne<any>(
        client,
        "SELECT status FROM cash_sessions WHERE id = $1",
        [sale.cash_session_id],
      );
      if (session?.status !== "OPEN") {
        throw new Error("La caja de esta venta ya fue cerrada; no se puede anular.");
      }
    }
    const storeId = await defaultStoreId(client);
    const warehouseId = await defaultWarehouseId(client);
    const items = await query<any>(
      client,
      "SELECT product_id, product_unit_id, qty_milli, factor_milli, cost_micros FROM sale_items WHERE sale_id = $1 ORDER BY seq",
      [saleId],
    );
    for (const item of items) {
      const baseQty = Math.trunc((Number(item.qty_milli) * Number(item.factor_milli)) / 1000);
      if (baseQty <= 0) continue;
      await client.query(
        `INSERT INTO stock_balances (product_id, warehouse_id, qty_milli, updated_at)
         VALUES ($1,$2,0,now()) ON CONFLICT (product_id, warehouse_id) DO NOTHING`,
        [item.product_id, warehouseId],
      );
      await client.query(
        "UPDATE stock_balances SET qty_milli = qty_milli + $1, updated_at = now() WHERE product_id = $2 AND warehouse_id = $3",
        [baseQty, item.product_id, warehouseId],
      );
      await client.query(
        `INSERT INTO inventory_movements
         (id, store_id, warehouse_id, product_id, product_unit_id, movement_type, qty_milli,
          unit_cost_micros, reference_type, reference_id, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,'SALE_CANCEL',$6,$7,'SALE',$8,$9,$10)`,
        [
          newId(), storeId, warehouseId, item.product_id, item.product_unit_id,
          baseQty, Number(item.cost_micros), saleId, `Anulación: ${reason}`, user.id,
        ],
      );
    }
    await client.query(
      "UPDATE sales SET status='CANCELLED', cancelled_at=now(), cancel_reason=$1 WHERE id=$2",
      [reason, saleId],
    );

    const sunat = await queryOne<any>(
      client,
      "SELECT id, status FROM sunat_documents WHERE sale_id = $1",
      [saleId],
    );
    if (sunat?.status === "ACCEPTED") {
      const creditPayload = {
        docType: "NOTA_CREDITO",
        refDocType: sale.doc_type,
        refSeries: sale.series,
        refNumber: sale.number,
        reason,
        currency: "PEN",
        totalCents: -Number(sale.total_cents),
        annulledAt: new Date().toISOString(),
      };
      await client.query(
        `UPDATE sunat_documents
         SET status='CREDIT_NOTE_REQUIRED', credit_note_payload=$1, credit_note_status='QUEUED',
             credit_note_attempts=0, credit_note_response=NULL, provider_message=$2, updated_at=now()
         WHERE sale_id=$3`,
        [
          JSON.stringify(creditPayload),
          `Venta anulada: ${reason}. Nota de crédito generada, pendiente de envío.`,
          saleId,
        ],
      );
    } else if (sunat) {
      await client.query(
        "UPDATE sunat_documents SET status='VOIDED', provider_message=COALESCE(provider_message,$1), updated_at=now() WHERE sale_id=$2",
        [`Venta anulada: ${reason}`, saleId],
      );
    }

    if (sale.cash_session_id) {
      const expected = await cashExpected(client, sale.cash_session_id);
      await client.query("UPDATE cash_sessions SET expected_cents=$1 WHERE id=$2", [
        expected,
        sale.cash_session_id,
      ]);
    }
    await audit(client, user.id, "SALE_CANCELLED", "sale", saleId, { reason, authorizedBy });
  });

  return loadSaleDetail(getPool(), saleId);
}

// --------------------------------------------------------------- caja

export async function cashSessionDetail(
  q: Queryable,
  sessionId: string,
): Promise<CashSessionDetail> {
  const row = await queryOne<any>(
    q,
    `SELECT cs.id, cs.status, cs.opening_cents, cs.expected_cents, cs.counted_cents,
            cs.difference_cents, cs.counted_yape_cents, cs.yape_difference_cents,
            cs.opened_at, cs.closed_at, cs.notes, u.full_name AS cashier
     FROM cash_sessions cs
     LEFT JOIN users u ON u.id = cs.user_id
     WHERE cs.id = $1`,
    [sessionId],
  );
  if (!row) throw new Error("La sesión de caja no existe.");
  const totals = await queryOne<any>(
    q,
    "SELECT COUNT(*) AS count, COALESCE(SUM(total_cents),0) AS total FROM sales WHERE cash_session_id = $1 AND status = 'COMPLETED'",
    [sessionId],
  );
  const payments = await query<any>(
    q,
    `SELECT sp.method, COALESCE(SUM(sp.amount_cents),0) AS total, COUNT(*) AS count
     FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
     WHERE s.cash_session_id = $1 AND s.status = 'COMPLETED'
     GROUP BY sp.method ORDER BY SUM(sp.amount_cents) DESC`,
    [sessionId],
  );
  const movements = await query<any>(
    q,
    `SELECT id, movement_type, amount_cents, reason, created_at
     FROM cash_movements WHERE cash_session_id = $1 ORDER BY created_at DESC`,
    [sessionId],
  );
  const cashSales = payments
    .filter((p: any) => p.method === "EFECTIVO")
    .reduce((sum: number, p: any) => sum + Number(p.total), 0);
  const yapeSales = payments
    .filter((p: any) => p.method === "YAPE")
    .reduce((sum: number, p: any) => sum + Number(p.total), 0);
  const cashIn = movements
    .filter((m: any) => m.movement_type === "IN")
    .reduce((sum: number, m: any) => sum + Number(m.amount_cents), 0);
  const cashOut = movements
    .filter((m: any) => m.movement_type === "OUT")
    .reduce((sum: number, m: any) => sum + Number(m.amount_cents), 0);
  return {
    id: row.id,
    status: row.status,
    openingCents: Number(row.opening_cents),
    expectedCents: Number(row.expected_cents),
    countedCents: Number(row.counted_cents),
    differenceCents: Number(row.difference_cents),
    countedYapeCents: Number(row.counted_yape_cents),
    yapeDifferenceCents: Number(row.yape_difference_cents),
    openedAt: new Date(row.opened_at).toISOString(),
    closedAt: row.closed_at ? new Date(row.closed_at).toISOString() : null,
    notes: row.notes,
    cashier: row.cashier,
    salesCount: Number(totals?.count ?? 0),
    salesTotalCents: Number(totals?.total ?? 0),
    cashSalesCents: cashSales,
    cashInCents: cashIn,
    cashOutCents: cashOut,
    expectedLiveCents: Number(row.opening_cents) + cashSales + cashIn - cashOut,
    yapeSalesCents: yapeSales,
    payments: payments.map((p: any) => ({
      method: p.method,
      amountCents: Number(p.total),
      count: Number(p.count),
    })),
    movements: movements.map((m: any) => ({
      id: m.id,
      movementType: m.movement_type,
      amountCents: Number(m.amount_cents),
      reason: m.reason,
      createdAt: new Date(m.created_at).toISOString(),
    })),
  };
}

export async function getOpenCashSession(
  q: Queryable,
  user: UserInfo,
): Promise<CashSessionDetail | null> {
  requirePermission(user, "cash.manage");
  const sessionId = await openSessionIdFor(q, user.id);
  if (!sessionId) return null;
  return cashSessionDetail(q, sessionId);
}

export async function getCashSessionDetail(
  q: Queryable,
  user: UserInfo,
  sessionId: string,
): Promise<CashSessionDetail> {
  requirePermission(user, "cash.manage");
  return cashSessionDetail(q, sessionId);
}

export async function openCashSession(
  user: UserInfo,
  openingCents: number,
  notes?: string | null,
): Promise<CashSessionDetail> {
  requirePermission(user, "cash.manage");
  if (openingCents < 0) throw new Error("El monto de apertura no puede ser negativo.");
  return withTx(async (client) => {
    const existing = await openSessionIdFor(client);
    if (existing) throw new Error("Ya hay una caja abierta. Ciérrala antes de abrir otra.");
    const sessionId = newId();
    await client.query(
      `INSERT INTO cash_sessions
       (id, store_id, warehouse_id, user_id, status, opening_cents, expected_cents, counted_cents, difference_cents, notes)
       VALUES ($1,$2,$3,$4,'OPEN',$5,$5,0,0,$6)`,
      [
        sessionId,
        await defaultStoreId(client),
        await defaultWarehouseId(client),
        user.id,
        openingCents,
        notes?.trim() ? notes.trim() : null,
      ],
    );
    return cashSessionDetail(client, sessionId);
  });
}

export async function addCashMovement(
  user: UserInfo,
  movementType: string,
  amountCents: number,
  reason?: string | null,
): Promise<CashSessionDetail> {
  requirePermission(user, "cash.manage");
  const type = movementType.trim().toUpperCase();
  if (type !== "IN" && type !== "OUT") throw new Error("El tipo de movimiento debe ser IN o OUT.");
  if (amountCents <= 0) throw new Error("El monto del movimiento debe ser mayor que cero.");
  return withTx(async (client) => {
    const sessionId = await openSessionIdFor(client, user.id);
    if (!sessionId) throw new Error("No hay una caja abierta.");
    await client.query(
      "INSERT INTO cash_movements (id, cash_session_id, movement_type, amount_cents, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6)",
      [newId(), sessionId, type, amountCents, reason?.trim() ? reason.trim() : null, user.id],
    );
    const expected = await cashExpected(client, sessionId);
    await client.query("UPDATE cash_sessions SET expected_cents=$1 WHERE id=$2", [expected, sessionId]);
    return cashSessionDetail(client, sessionId);
  });
}

export async function closeCashSession(
  user: UserInfo,
  countedCents: number,
  countedYapeCents: number,
  notes?: string | null,
): Promise<CashSessionDetail> {
  requirePermission(user, "cash.manage");
  if (countedCents < 0) throw new Error("El monto en efectivo contado no puede ser negativo.");
  if (countedYapeCents < 0) throw new Error("El monto de Yape contado no puede ser negativo.");
  return withTx(async (client) => {
    const sessionId = await openSessionIdFor(client, user.id);
    if (!sessionId) throw new Error("No hay una caja abierta.");
    const expected = await cashExpected(client, sessionId);
    const difference = countedCents - expected;
    const yapeRow = await queryOne<any>(
      client,
      `SELECT COALESCE(SUM(sp.amount_cents),0) AS total
       FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
       WHERE s.cash_session_id = $1 AND s.status = 'COMPLETED' AND sp.method = 'YAPE'`,
      [sessionId],
    );
    const yapeExpected = Number(yapeRow?.total ?? 0);
    const yapeDifference = countedYapeCents - yapeExpected;
    await client.query(
      `UPDATE cash_sessions
       SET status='CLOSED', expected_cents=$1, counted_cents=$2, difference_cents=$3,
           counted_yape_cents=$4, yape_difference_cents=$5, closed_at=now(),
           notes=COALESCE($6, notes)
       WHERE id=$7`,
      [
        expected, countedCents, difference, countedYapeCents, yapeDifference,
        notes?.trim() ? notes.trim() : null, sessionId,
      ],
    );
    await audit(client, user.id, "CASH_CLOSED", "cash_session", sessionId, {
      expectedCents: expected,
      countedCents,
      differenceCents: difference,
      yapeExpectedCents: yapeExpected,
      countedYapeCents,
      yapeDifferenceCents: yapeDifference,
    });
    return cashSessionDetail(client, sessionId);
  });
}

export async function listCashSessions(
  q: Queryable,
  user: UserInfo,
  limitArg: number | null,
): Promise<CashSessionRow[]> {
  requirePermission(user, "cash.manage");
  const limit = Math.min(100, Math.max(1, limitArg ?? 20));
  const rows = await query<any>(
    q,
    `SELECT cs.id, cs.status, cs.opening_cents, cs.expected_cents, cs.counted_cents,
            cs.difference_cents, cs.opened_at, cs.closed_at, u.full_name AS cashier,
            (SELECT COUNT(*) FROM sales s WHERE s.cash_session_id = cs.id AND s.status = 'COMPLETED') AS sales_count
     FROM cash_sessions cs
     LEFT JOIN users u ON u.id = cs.user_id
     ORDER BY cs.opened_at DESC LIMIT $1`,
    [limit],
  );
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    openingCents: Number(row.opening_cents),
    expectedCents: Number(row.expected_cents),
    countedCents: Number(row.counted_cents),
    differenceCents: Number(row.difference_cents),
    openedAt: new Date(row.opened_at).toISOString(),
    closedAt: row.closed_at ? new Date(row.closed_at).toISOString() : null,
    cashier: row.cashier,
    salesCount: Number(row.sales_count),
  }));
}

// --------------------------------------------------------------- borradores

function draftVisible(user: UserInfo, ownerId: string | null): boolean {
  return ownerId === user.id || hasPermission(user, "inventory.manage");
}

export async function savePosDraft(
  user: UserInfo,
  input: PosDraftInput,
): Promise<PosDraftDetail> {
  requirePermission(user, "sales.create");
  if (!input.items?.length) throw new Error("El borrador necesita al menos un producto.");
  const rawDoc = (input.docType ?? "TICKET").toUpperCase();
  const docType =
    rawDoc === "BOLETA" ? "BOLETA" : rawDoc === "FACTURA" ? "FACTURA" : rawDoc === "COTIZACION" ? "COTIZACION" : "TICKET";
  const clean = (value?: string | null) => (value?.trim() ? value.trim() : null);
  const label =
    clean(input.label) ??
    `Borrador ${new Intl.DateTimeFormat("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date())}`;

  return withTx(async (client) => {
    interface DraftLine {
      productId: string; productUnitId: string; sku: string; description: string;
      presentation: string; factorMilli: number; priceCents: number; taxRateBps: number;
      qtyMilli: number; discountCents: number;
    }
    const lines: DraftLine[] = [];
    let totalCents = 0;
    for (const item of input.items) {
      if (item.qtyMilli <= 0) throw new Error("La cantidad de cada producto debe ser mayor que cero.");
      const discountCents = item.discountCents ?? 0;
      if (discountCents < 0) throw new Error("El descuento no puede ser negativo.");
      const row = await queryOne<any>(
        client,
        `SELECT pu.product_id, p.sku, p.name AS product_name, pu.name AS presentation,
                pu.factor_milli, p.tax_rate_bps,
                CASE WHEN pu.sale_price_cents > 0 THEN pu.sale_price_cents
                     ELSE CAST(ROUND(base.sale_price_cents * pu.factor_milli / 1000.0) AS BIGINT)
                END AS price
         FROM product_units pu
         JOIN products p ON p.id = pu.product_id
         JOIN product_units base ON base.product_id = p.id AND base.is_default = 1
         WHERE pu.id = $1 AND p.deleted_at IS NULL`,
        [item.productUnitId],
      );
      if (!row) throw new Error("Uno de los productos del borrador ya no existe.");
      const gross = Math.round((Number(row.price) * item.qtyMilli) / 1000);
      if (discountCents > gross) {
        throw new Error(`El descuento de «${row.product_name}» supera el importe de la línea.`);
      }
      totalCents += gross - discountCents;
      lines.push({
        productId: row.product_id,
        productUnitId: item.productUnitId,
        sku: row.sku,
        description:
          Number(row.factor_milli) > 1000
            ? `${row.product_name} (${row.presentation})`
            : row.product_name,
        presentation: row.presentation,
        factorMilli: Number(row.factor_milli),
        priceCents: Number(row.price),
        taxRateBps: Number(row.tax_rate_bps),
        qtyMilli: item.qtyMilli,
        discountCents,
      });
    }

    const paymentsJson = JSON.stringify(
      (input.payments ?? [])
        .filter((p) => p.amountCents > 0)
        .map((p) => ({
          method: p.method.trim().toUpperCase(),
          amountCents: p.amountCents,
          reference: p.reference ?? null,
        })),
    );

    let draftId: string;
    if (input.id) {
      const existing = await queryOne<any>(
        client,
        "SELECT user_id FROM pos_drafts WHERE id = $1",
        [input.id],
      );
      if (!existing) throw new Error("El borrador que intentas actualizar ya no existe.");
      if (!draftVisible(user, existing.user_id)) {
        throw new Error("El borrador no existe o no es tuyo.");
      }
      await client.query("DELETE FROM pos_draft_items WHERE draft_id = $1", [input.id]);
      await client.query(
        `UPDATE pos_drafts SET label=$1, doc_type=$2, customer_name=$3, customer_doc=$4,
            customer_phone=$5, customer_email=$6, customer_address=$7, payments_json=$8,
            total_cents=$9, item_count=$10, updated_at=now()
         WHERE id=$11`,
        [
          label, docType, clean(input.customerName), clean(input.customerDoc),
          clean(input.customerPhone), clean(input.customerEmail), clean(input.customerAddress),
          paymentsJson, totalCents, lines.length, input.id,
        ],
      );
      draftId = input.id;
    } else {
      draftId = newId();
      await client.query(
        `INSERT INTO pos_drafts
         (id, user_id, label, doc_type, customer_name, customer_doc, customer_phone,
          customer_email, customer_address, payments_json, total_cents, item_count)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          draftId, user.id, label, docType, clean(input.customerName), clean(input.customerDoc),
          clean(input.customerPhone), clean(input.customerEmail), clean(input.customerAddress),
          paymentsJson, totalCents, lines.length,
        ],
      );
    }

    for (const line of lines) {
      await client.query(
        `INSERT INTO pos_draft_items
         (id, draft_id, product_id, product_unit_id, sku, description, presentation,
          factor_milli, price_cents, tax_rate_bps, qty_milli, discount_cents)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          newId(), draftId, line.productId, line.productUnitId, line.sku, line.description,
          line.presentation, line.factorMilli, line.priceCents, line.taxRateBps,
          line.qtyMilli, line.discountCents,
        ],
      );
    }
    await audit(client, user.id, "POS_DRAFT_SAVED", "pos_draft", draftId, { label, totalCents });
    return loadPosDraft(client, user, draftId);
  });
}

export async function loadPosDraft(
  q: Queryable,
  user: UserInfo,
  draftId: string,
): Promise<PosDraftDetail> {
  const row = await queryOne<any>(
    q,
    "SELECT id, label, doc_type, customer_name, customer_doc, customer_phone, customer_email, customer_address, payments_json, total_cents, created_at, updated_at, user_id FROM pos_drafts WHERE id = $1",
    [draftId],
  );
  if (!row) throw new Error("El borrador no existe.");
  if (!draftVisible(user, row.user_id)) {
    throw new Error("El borrador no existe o no es tuyo.");
  }
  const items = await query<any>(
    q,
    `SELECT product_id, product_unit_id, sku, description, presentation, factor_milli,
            price_cents, tax_rate_bps, qty_milli, discount_cents
     FROM pos_draft_items WHERE draft_id = $1 ORDER BY seq`,
    [draftId],
  );
  let payments: any[] = [];
  try {
    payments = JSON.parse(row.payments_json || "[]");
  } catch {
    payments = [];
  }
  return {
    id: row.id,
    label: row.label,
    docType: row.doc_type,
    customerName: row.customer_name,
    customerDoc: row.customer_doc,
    customerPhone: row.customer_phone,
    customerEmail: row.customer_email,
    customerAddress: row.customer_address,
    totalCents: Number(row.total_cents),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    payments: payments.map((p: any) => ({
      method: p.method,
      amountCents: Number(p.amountCents ?? p.amount_cents ?? 0),
      reference: p.reference ?? null,
    })),
    items: items.map((item: any) => ({
      productId: item.product_id,
      productUnitId: item.product_unit_id,
      sku: item.sku,
      description: item.description,
      presentation: item.presentation,
      factorMilli: Number(item.factor_milli),
      priceCents: Number(item.price_cents),
      taxRateBps: Number(item.tax_rate_bps),
      qtyMilli: Number(item.qty_milli),
      discountCents: Number(item.discount_cents),
    })),
  };
}

export async function listPosDrafts(q: Queryable, user: UserInfo): Promise<PosDraftRow[]> {
  requirePermission(user, "sales.create");
  const seesAll = hasPermission(user, "inventory.manage");
  const rows = seesAll
    ? await query<any>(
        q,
        `SELECT d.id, d.label, d.doc_type, d.customer_name, d.total_cents, d.item_count,
                u.full_name AS cashier, d.created_at, d.updated_at
         FROM pos_drafts d LEFT JOIN users u ON u.id = d.user_id
         ORDER BY d.updated_at DESC`,
      )
    : await query<any>(
        q,
        `SELECT d.id, d.label, d.doc_type, d.customer_name, d.total_cents, d.item_count,
                u.full_name AS cashier, d.created_at, d.updated_at
         FROM pos_drafts d LEFT JOIN users u ON u.id = d.user_id
         WHERE d.user_id = $1
         ORDER BY d.updated_at DESC`,
        [user.id],
      );
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    docType: row.doc_type,
    customerName: row.customer_name,
    totalCents: Number(row.total_cents),
    itemCount: Number(row.item_count),
    cashier: row.cashier,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
}

export async function getPosDraft(
  q: Queryable,
  user: UserInfo,
  draftId: string,
): Promise<PosDraftDetail> {
  requirePermission(user, "sales.create");
  return loadPosDraft(q, user, draftId);
}

export async function deletePosDraft(
  q: Queryable,
  user: UserInfo,
  draftId: string,
): Promise<void> {
  requirePermission(user, "sales.create");
  await loadPosDraft(q, user, draftId);
  await withTx(async (client) => {
    await client.query("DELETE FROM pos_drafts WHERE id = $1", [draftId]);
    await audit(client, user.id, "POS_DRAFT_DELETED", "pos_draft", draftId, {});
  });
}
