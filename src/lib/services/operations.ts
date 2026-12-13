import {
  audit,
  defaultStoreId,
  defaultWarehouseId,
  getSetting,
  newId,
  query,
  queryOne,
  setSetting,
  withTx,
  type Queryable,
} from "../db";
import {
  hasPermission,
  hashPassword,
  requireAnyPermission,
  requirePermission,
  verifyPassword,
} from "../auth";
import { customerCreditBalance } from "./sales";
import type { UserInfo } from "../../types";
import type {
  AuditLogRow,
  CreateCustomerInput,
  CreatePurchaseInput,
  CreateUserInput,
  CreditPaymentRow,
  CustomerRow,
  KardexRow,
  PurchaseDetail,
  PurchaseRow,
  ReportsData,
  SettingEntry,
  SupplierRow,
  UserRow,
} from "../../types";

// --------------------------------------------------------------- contraseña / PIN

async function verifyOwnPassword(q: Queryable, userId: string, password: string): Promise<void> {
  const row = await queryOne<any>(q, "SELECT password_hash FROM users WHERE id = $1", [userId]);
  if (!row || !(await verifyPassword(row.password_hash, password))) {
    throw new Error("Tu contraseña actual no es correcta.");
  }
}

export async function changePassword(
  q: Queryable,
  user: UserInfo,
  current: string,
  next: string,
): Promise<void> {
  if (next.length < 6) throw new Error("La contraseña nueva debe tener al menos 6 caracteres.");
  await verifyOwnPassword(q, user.id, current);
  const hash = await hashPassword(next);
  await q.query(
    "UPDATE users SET password_hash=$1, must_change_password=0, updated_at=now() WHERE id=$2",
    [hash, user.id],
  );
}

export async function setMyPin(
  q: Queryable,
  user: UserInfo,
  currentPassword: string,
  newPin: string,
): Promise<void> {
  const pin = newPin.trim();
  if (pin.length < 4 || pin.length > 8 || !/^\d+$/.test(pin)) {
    throw new Error("El PIN debe ser numérico, de 4 a 8 dígitos.");
  }
  await verifyOwnPassword(q, user.id, currentPassword);
  const pinHash = await hashPassword(pin);
  await q.query("UPDATE users SET pin_hash=$1, updated_at=now() WHERE id=$2", [pinHash, user.id]);
  await audit(q, user.id, "PIN_SET", "user", user.id, {});
}

export async function clearMyPin(q: Queryable, user: UserInfo, currentPassword: string): Promise<void> {
  await verifyOwnPassword(q, user.id, currentPassword);
  await q.query("UPDATE users SET pin_hash=NULL, updated_at=now() WHERE id=$1", [user.id]);
  await audit(q, user.id, "PIN_CLEARED", "user", user.id, {});
}

// --------------------------------------------------------------- usuarios

export async function listUsers(q: Queryable, user: UserInfo): Promise<UserRow[]> {
  requirePermission(user, "users.manage");
  const rows = await query<any>(
    q,
    `SELECT u.id, u.username, u.full_name, u.is_active, u.last_login_at, u.created_at,
            COALESCE(string_agg(DISTINCT r.code, ','), '') AS codes
     FROM users u
     LEFT JOIN user_roles ur ON ur.user_id = u.id
     LEFT JOIN roles r ON r.id = ur.role_id
     GROUP BY u.id
     ORDER BY u.username`,
  );
  return rows.map((row) => ({
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    isActive: Number(row.is_active) !== 0,
    roles: row.codes ? String(row.codes).split(",") : [],
    lastLoginAt: row.last_login_at ? new Date(row.last_login_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

export async function createUser(
  q: Queryable,
  user: UserInfo,
  input: CreateUserInput,
): Promise<UserInfo> {
  requirePermission(user, "users.manage");
  const username = input.username.trim();
  if (!username || !input.fullName.trim()) {
    throw new Error("El usuario y el nombre completo son obligatorios.");
  }
  if (input.password.length < 6) {
    throw new Error("La contraseña debe tener al menos 6 caracteres.");
  }
  const role = await queryOne<any>(q, "SELECT id, code FROM roles WHERE code = $1", [
    input.roleCode.trim(),
  ]);
  if (!role) throw new Error(`Rol no válido: ${input.roleCode}`);
  const exists = await queryOne<any>(q, "SELECT id FROM users WHERE username ILIKE $1", [username]);
  if (exists) throw new Error("Ya existe un usuario con ese nombre.");
  const id = newId();
  const hash = await hashPassword(input.password);
  await withTx(async (client) => {
    await client.query(
      `INSERT INTO users (id, store_id, username, full_name, password_hash, is_active, must_change_password)
       VALUES ($1,$2,$3,$4,$5,1,1)`,
      [id, await defaultStoreId(client), username, input.fullName.trim(), hash],
    );
    await client.query("INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2)", [id, role.id]);
    await audit(client, user.id, "USER_CREATED", "user", id, { username });
  });
  const { loadUserInfo } = await import("../auth");
  const created = await loadUserInfo(q, id);
  if (!created) throw new Error("No se pudo cargar el usuario.");
  return created;
}

export async function setUserActive(
  q: Queryable,
  user: UserInfo,
  userId: string,
  active: boolean,
): Promise<void> {
  requirePermission(user, "users.manage");
  if (!active && user.id === userId) {
    throw new Error("No puedes desactivar tu propio usuario.");
  }
  const result = await q.query("UPDATE users SET is_active=$1, updated_at=now() WHERE id=$2", [
    active ? 1 : 0,
    userId,
  ]);
  if (!result.rowCount) throw new Error("El usuario no existe.");
  await audit(q, user.id, "USER_ACTIVE_CHANGED", "user", userId, { active });
}

// --------------------------------------------------------------- compras

interface PurchaseLineDraft {
  productId: string;
  productUnitId: string;
  baseUnitId: string;
  description: string;
  qtyMilli: number;
  factorMilli: number;
  grossUnitMicros: number;
  netUnitMicros: number;
  taxBps: number;
  grossMicros: number;
  baseQtyMilli: number;
  currentBaseCostMicros: number;
  expiresAt: string | null;
  salePriceCents: number | null;
}

function validateExpiry(value: string | null | undefined): string | null {
  const clean = (value ?? "").trim();
  if (!clean) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    throw new Error("La fecha de vencimiento debe tener el formato AAAA-MM-DD.");
  }
  return clean;
}

export async function createPurchase(
  user: UserInfo,
  input: CreatePurchaseInput,
): Promise<PurchaseDetail> {
  requirePermission(user, "purchases.manage");
  if (!input.items?.length) throw new Error("Agrega al menos un producto a la compra.");
  const docTypeRaw = (input.docType ?? "FACTURA").trim().toUpperCase();
  const docType =
    docTypeRaw === "BOLETA" ? "BOLETA" : docTypeRaw === "TICKET" ? "TICKET" : "FACTURA";

  return withTx(async (client) => {
    const warehouseId = await defaultWarehouseId(client);
    const storeId = await defaultStoreId(client);

    // Proveedor por documento o por nombre (se crea si no existe).
    let supplierId: string | null = null;
    const supplierTax = (input.supplierTaxId ?? "").trim() || null;
    const supplierName = (input.supplierName ?? "").trim() || null;
    if (supplierTax) {
      const found = await queryOne<any>(client, "SELECT id FROM suppliers WHERE tax_id = $1 LIMIT 1", [
        supplierTax,
      ]);
      supplierId = found?.id ?? null;
    }
    if (!supplierId && supplierName) {
      const found = await queryOne<any>(
        client,
        "SELECT id FROM suppliers WHERE name ILIKE $1 LIMIT 1",
        [supplierName],
      );
      if (found) {
        supplierId = found.id;
      } else {
        supplierId = newId();
        await client.query("INSERT INTO suppliers (id, name, tax_id) VALUES ($1,$2,$3)", [
          supplierId, supplierName, supplierTax,
        ]);
      }
    }

    const lines: PurchaseLineDraft[] = [];
    let totalGrossMicros = 0n;
    let totalTaxMicros = 0n;
    for (const item of input.items) {
      if (item.qtyMilli <= 0) throw new Error("La cantidad de cada producto debe ser mayor que cero.");
      if (item.unitCostMicros < 0) throw new Error("El costo unitario no puede ser negativo.");
      if (
        item.salePriceCents !== undefined &&
        item.salePriceCents !== null &&
        (!Number.isFinite(item.salePriceCents) || item.salePriceCents <= 0)
      ) {
        throw new Error("El precio de venta actualizado debe ser mayor que cero.");
      }
      const expiresAt = validateExpiry(item.expiresAt);
      const row = await queryOne<any>(
        client,
        `SELECT pu.product_id, p.name AS product_name, pu.name AS presentation, pu.factor_milli,
                p.tax_rate_bps, base.id AS base_unit_id, base.cost_micros AS base_cost,
                COALESCE(sb.qty_milli,0) AS stock
         FROM product_units pu
         JOIN products p ON p.id = pu.product_id
         JOIN product_units base ON base.product_id = p.id AND base.is_default = 1
         LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $2
         WHERE pu.id = $1 AND p.deleted_at IS NULL`,
        [item.productUnitId, warehouseId],
      );
      if (!row) throw new Error("Uno de los productos de la compra ya no está disponible.");
      const factorMilli = Number(row.factor_milli);
      const baseQtyMilli = Math.trunc((item.qtyMilli * factorMilli) / 1000);
      if (baseQtyMilli <= 0) {
        throw new Error(`La cantidad de «${row.product_name}» es demasiado pequeña.`);
      }
      const taxBps = Number(row.tax_rate_bps);
      const taxUnit =
        taxBps > 0
          ? Math.round((item.unitCostMicros * taxBps) / (10_000 + taxBps))
          : 0;
      const netUnit = item.unitCostMicros - taxUnit;
      const grossMicros = Math.round((item.qtyMilli * item.unitCostMicros) / 1000);
      const lineTax = Math.round((item.qtyMilli * taxUnit) / 1000);
      totalGrossMicros += BigInt(grossMicros);
      totalTaxMicros += BigInt(lineTax);
      lines.push({
        productId: row.product_id,
        productUnitId: item.productUnitId,
        baseUnitId: row.base_unit_id,
        description:
          factorMilli > 1000
            ? `${row.product_name} (${row.presentation})`
            : row.product_name,
        qtyMilli: item.qtyMilli,
        factorMilli,
        grossUnitMicros: item.unitCostMicros,
        netUnitMicros: netUnit,
        taxBps,
        grossMicros,
        baseQtyMilli,
        currentBaseCostMicros: Number(row.base_cost),
        expiresAt,
        salePriceCents:
          item.salePriceCents !== undefined && item.salePriceCents !== null
            ? Math.round(item.salePriceCents)
            : null,
      });
    }

    const totalCents = Number((totalGrossMicros + 5000n) / 10000n);
    const taxCents = Number((totalTaxMicros + 5000n) / 10000n);
    const subtotalCents = totalCents - taxCents;
    const lastRow = await queryOne<any>(
      client,
      "SELECT COALESCE(MAX(CAST(substring(number FROM 2) AS INTEGER)),0) AS maxnum FROM purchases",
    );
    const number = `C${String(Number(lastRow?.maxnum ?? 0) + 1).padStart(6, "0")}`;
    const purchaseId = newId();

    await client.query(
      `INSERT INTO purchases
       (id, store_id, warehouse_id, supplier_id, user_id, number, document_number, doc_type,
        status, currency, subtotal_cents, tax_cents, total_cents, notes, received_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'RECEIVED','PEN',$9,$10,$11,$12,now())`,
      [
        purchaseId, storeId, warehouseId, supplierId, user.id, number,
        (input.documentNumber ?? "").trim() || null, docType,
        subtotalCents, taxCents, totalCents, (input.notes ?? "").trim() || null,
      ],
    );

    for (const line of lines) {
      await client.query(
        `INSERT INTO purchase_items
         (id, purchase_id, product_id, product_unit_id, description, qty_milli, factor_milli,
          unit_cost_micros, tax_rate_bps, total_cost_micros, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          newId(), purchaseId, line.productId, line.productUnitId, line.description,
          line.qtyMilli, line.factorMilli, line.grossUnitMicros, line.taxBps,
          line.grossMicros, line.expiresAt,
        ],
      );
      if (line.expiresAt) {
        await client.query("UPDATE products SET expires_at=$1, updated_at=now() WHERE id=$2", [
          line.expiresAt, line.productId,
        ]);
      }
      if (line.salePriceCents !== null) {
        await client.query("UPDATE product_units SET sale_price_cents=$1 WHERE id=$2", [
          line.salePriceCents, line.productUnitId,
        ]);
      }

      // Costo promedio ponderado releído al momento de aplicar cada línea.
      const newBaseCost = Math.trunc((line.netUnitMicros * 1000) / line.factorMilli);
      const current = await queryOne<any>(
        client,
        `SELECT COALESCE(sb.qty_milli,0) AS qty, pu.cost_micros AS cost
         FROM product_units pu
         LEFT JOIN stock_balances sb ON sb.product_id = pu.product_id AND sb.warehouse_id = $2
         WHERE pu.id = $1`,
        [line.baseUnitId, warehouseId],
      );
      const stockNow = Number(current?.qty ?? 0);
      const costNow = Number(current?.cost ?? line.currentBaseCostMicros);
      const weighted =
        stockNow > 0
          ? Math.round((stockNow * costNow + line.baseQtyMilli * newBaseCost) / (stockNow + line.baseQtyMilli))
          : newBaseCost;
      await client.query("UPDATE product_units SET cost_micros=$1 WHERE id=$2", [weighted, line.baseUnitId]);
      if (line.productUnitId !== line.baseUnitId) {
        await client.query("UPDATE product_units SET cost_micros=$1 WHERE id=$2", [
          Math.max(0, line.netUnitMicros), line.productUnitId,
        ]);
      }

      await client.query(
        `INSERT INTO stock_balances (product_id, warehouse_id, qty_milli, updated_at)
         VALUES ($1,$2,0,now())
         ON CONFLICT (product_id, warehouse_id) DO NOTHING`,
        [line.productId, warehouseId],
      );
      await client.query(
        "UPDATE stock_balances SET qty_milli = qty_milli + $1, updated_at = now() WHERE product_id = $2 AND warehouse_id = $3",
        [line.baseQtyMilli, line.productId, warehouseId],
      );
      await client.query(
        `INSERT INTO inventory_movements
         (id, store_id, warehouse_id, product_id, product_unit_id, movement_type, qty_milli,
          unit_cost_micros, reference_type, reference_id, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,'PURCHASE',$6,$7,'PURCHASE',$8,$9,$10)`,
        [
          newId(), storeId, warehouseId, line.productId, line.productUnitId,
          line.baseQtyMilli, newBaseCost, purchaseId, `Compra ${number}`, user.id,
        ],
      );
    }

    await audit(client, user.id, "PURCHASE_RECEIVED", "purchase", purchaseId, {
      number, totalCents,
    });
    return getPurchaseDetail(client, user, purchaseId);
  });
}

export async function listSuppliers(q: Queryable, user: UserInfo): Promise<SupplierRow[]> {
  requirePermission(user, "purchases.manage");
  const rows = await query<any>(
    q,
    `SELECT s.id, s.name, s.tax_id, s.phone,
            (SELECT COUNT(*) FROM purchases p WHERE p.supplier_id = s.id) AS purchases,
            COALESCE((SELECT SUM(total_cents) FROM purchases p WHERE p.supplier_id = s.id),0)
            - COALESCE((SELECT SUM(pp.amount_cents) FROM purchase_payments pp
                        JOIN purchases p2 ON p2.id = pp.purchase_id
                        WHERE p2.supplier_id = s.id),0) AS balance
     FROM suppliers s
     ORDER BY purchases DESC, s.name`,
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    taxId: row.tax_id,
    phone: row.phone,
    purchasesCount: Number(row.purchases),
    balanceCents: Number(row.balance),
  }));
}

async function purchasePaid(q: Queryable, purchaseId: string): Promise<number> {
  const row = await queryOne<any>(
    q,
    "SELECT COALESCE(SUM(amount_cents),0) AS total FROM purchase_payments WHERE purchase_id = $1",
    [purchaseId],
  );
  return Number(row?.total ?? 0);
}

export async function listPurchases(
  q: Queryable,
  user: UserInfo,
  limitArg: number | null,
): Promise<PurchaseRow[]> {
  requirePermission(user, "purchases.manage");
  const limit = Math.min(200, Math.max(1, limitArg ?? 30));
  const rows = await query<any>(
    q,
    `SELECT p.id, p.number, p.doc_type, p.document_number, s.name AS supplier, p.status,
            p.total_cents, p.received_at,
            (SELECT COUNT(*) FROM purchase_items pi WHERE pi.purchase_id = p.id) AS item_count,
            COALESCE((SELECT SUM(amount_cents) FROM purchase_payments pp WHERE pp.purchase_id = p.id),0) AS paid
     FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id
     ORDER BY p.received_at DESC LIMIT $1`,
    [limit],
  );
  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    docType: row.doc_type,
    documentNumber: row.document_number,
    supplierName: row.supplier,
    status: row.status,
    totalCents: Number(row.total_cents),
    paidCents: Number(row.paid),
    balanceCents: Number(row.total_cents) - Number(row.paid),
    itemCount: Number(row.item_count),
    receivedAt: new Date(row.received_at).toISOString(),
  }));
}

export async function getPurchaseDetail(
  q: Queryable,
  user: UserInfo,
  purchaseId: string,
): Promise<PurchaseDetail> {
  requirePermission(user, "purchases.manage");
  const row = await queryOne<any>(
    q,
    `SELECT p.id, p.number, p.doc_type, p.document_number, s.name AS supplier, p.status,
            p.subtotal_cents, p.tax_cents, p.total_cents, p.notes, p.received_at
     FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id
     WHERE p.id = $1`,
    [purchaseId],
  );
  if (!row) throw new Error("La compra no existe.");
  const items = await query<any>(
    q,
    `SELECT description, qty_milli, factor_milli, unit_cost_micros, total_cost_micros
     FROM purchase_items WHERE purchase_id = $1 ORDER BY seq`,
    [purchaseId],
  );
  const payments = await query<any>(
    q,
    `SELECT id, method, amount_cents, reference, created_at
     FROM purchase_payments WHERE purchase_id = $1 ORDER BY created_at DESC`,
    [purchaseId],
  );
  const paid = await purchasePaid(q, purchaseId);
  return {
    id: row.id,
    number: row.number,
    docType: row.doc_type,
    documentNumber: row.document_number,
    supplierName: row.supplier,
    status: row.status,
    subtotalCents: Number(row.subtotal_cents),
    taxCents: Number(row.tax_cents),
    totalCents: Number(row.total_cents),
    paidCents: paid,
    balanceCents: Number(row.total_cents) - paid,
    notes: row.notes,
    receivedAt: new Date(row.received_at).toISOString(),
    items: items.map((item) => ({
      description: item.description,
      qtyMilli: Number(item.qty_milli),
      factorMilli: Number(item.factor_milli),
      unitCostMicros: Number(item.unit_cost_micros),
      totalCostMicros: Number(item.total_cost_micros),
    })),
    payments: payments.map((p) => ({
      id: p.id,
      method: p.method,
      amountCents: Number(p.amount_cents),
      reference: p.reference,
      createdAt: new Date(p.created_at).toISOString(),
    })),
  };
}

export async function addPurchasePayment(
  user: UserInfo,
  purchaseId: string,
  amountCents: number,
  method: string,
  reference?: string | null,
): Promise<PurchaseDetail> {
  requirePermission(user, "purchases.manage");
  if (amountCents <= 0) throw new Error("El monto del pago debe ser mayor que cero.");
  const cleanMethod = method.trim().toUpperCase();
  if (!["EFECTIVO", "YAPE", "PLIN", "TARJETA", "TRANSFERENCIA"].includes(cleanMethod)) {
    throw new Error("Medio de pago no válido.");
  }
  return withTx(async (client) => {
    const purchase = await queryOne<any>(client, "SELECT total_cents FROM purchases WHERE id = $1", [
      purchaseId,
    ]);
    if (!purchase) throw new Error("La compra no existe.");
    const paid = await purchasePaid(client, purchaseId);
    if (paid + amountCents > Number(purchase.total_cents)) {
      throw new Error("El pago supera el saldo pendiente de la compra.");
    }
    await client.query(
      "INSERT INTO purchase_payments (id, purchase_id, user_id, amount_cents, method, reference) VALUES ($1,$2,$3,$4,$5,$6)",
      [newId(), purchaseId, user.id, amountCents, cleanMethod, reference?.trim() ? reference.trim() : null],
    );
    return getPurchaseDetail(client, user, purchaseId);
  });
}

// --------------------------------------------------------------- clientes / fiado

export async function listCustomers(q: Queryable, user: UserInfo): Promise<CustomerRow[]> {
  requirePermission(user, "sales.create");
  const rows = await query<any>(
    q,
    `SELECT id, name, tax_id, phone, email, address, credit_limit_cents, created_at
     FROM customers ORDER BY name`,
  );
  const out: CustomerRow[] = [];
  for (const row of rows) {
    const creditTotal = await queryOne<any>(
      q,
      `SELECT COALESCE(SUM(sp.amount_cents),0) AS total
       FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
       WHERE s.customer_id = $1 AND s.status = 'COMPLETED' AND sp.method = 'FIADO'`,
      [row.id],
    );
    const paymentsTotal = await queryOne<any>(
      q,
      "SELECT COALESCE(SUM(amount_cents),0) AS total FROM credit_payments WHERE customer_id = $1",
      [row.id],
    );
    const credit = Number(creditTotal?.total ?? 0);
    const paid = Number(paymentsTotal?.total ?? 0);
    out.push({
      id: row.id,
      name: row.name,
      taxId: row.tax_id,
      phone: row.phone,
      email: row.email,
      address: row.address,
      creditLimitCents: Number(row.credit_limit_cents),
      balanceCents: credit - paid,
      creditTotalCents: credit,
      paymentsTotalCents: paid,
      createdAt: new Date(row.created_at).toISOString(),
    });
  }
  out.sort((a, b) => b.balanceCents - a.balanceCents);
  return out;
}

export async function createCustomer(
  q: Queryable,
  user: UserInfo,
  input: CreateCustomerInput,
): Promise<CustomerRow> {
  requirePermission(user, "sales.create");
  const name = input.name.trim();
  if (!name) throw new Error("El nombre del cliente es obligatorio.");
  if (input.creditLimitCents < 0) throw new Error("El límite de crédito no puede ser negativo.");
  const taxId = (input.taxId ?? "").trim() || null;
  if (taxId) {
    const exists = await queryOne<any>(q, "SELECT id FROM customers WHERE tax_id = $1", [taxId]);
    if (exists) throw new Error("Ya existe un cliente con ese documento.");
  }
  const id = newId();
  await q.query(
    `INSERT INTO customers (id, name, tax_id, phone, email, address, credit_limit_cents)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      id, name, taxId,
      (input.phone ?? "").trim() || null,
      (input.email ?? "").trim() || null,
      (input.address ?? "").trim() || null,
      input.creditLimitCents,
    ],
  );
  const customers = await listCustomers(q, user);
  const created = customers.find((customer) => customer.id === id);
  if (!created) throw new Error("No se pudo crear el cliente.");
  return created;
}

export async function recordCreditPayment(
  q: Queryable,
  user: UserInfo,
  customerId: string,
  amountCents: number,
  method: string,
  notes?: string | null,
): Promise<CustomerRow> {
  requirePermission(user, "sales.create");
  if (amountCents <= 0) throw new Error("El monto del pago debe ser mayor que cero.");
  const cleanMethod = method.trim().toUpperCase();
  if (!["EFECTIVO", "YAPE", "PLIN", "TARJETA", "TRANSFERENCIA"].includes(cleanMethod)) {
    throw new Error("Medio de pago no válido.");
  }
  const exists = await queryOne<any>(q, "SELECT id FROM customers WHERE id = $1", [customerId]);
  if (!exists) throw new Error("El cliente no existe.");
  await q.query(
    "INSERT INTO credit_payments (id, customer_id, user_id, amount_cents, method, notes) VALUES ($1,$2,$3,$4,$5,$6)",
    [newId(), customerId, user.id, amountCents, cleanMethod, notes?.trim() ? notes.trim() : null],
  );
  const customers = await listCustomers(q, user);
  const updated = customers.find((customer) => customer.id === customerId);
  if (!updated) throw new Error("Cliente no encontrado.");
  return updated;
}

export async function listCreditPayments(
  q: Queryable,
  user: UserInfo,
  customerId: string,
): Promise<CreditPaymentRow[]> {
  requirePermission(user, "sales.create");
  const rows = await query<any>(
    q,
    `SELECT id, method, amount_cents, notes, created_at
     FROM credit_payments WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [customerId],
  );
  return rows.map((row) => ({
    id: row.id,
    method: row.method,
    amountCents: Number(row.amount_cents),
    notes: row.notes,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

// --------------------------------------------------------------- reportes

export async function getReports(
  q: Queryable,
  user: UserInfo,
  daysArg: number,
): Promise<ReportsData> {
  requirePermission(user, "reports.view");
  const warehouseId = await defaultWarehouseId(q);
  const days = Math.min(365, Math.max(1, daysArg || 30));
  const startDate = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);

  const totals = await queryOne<any>(
    q,
    `SELECT COALESCE(SUM(total_cents),0) AS total, COUNT(*) AS count, COALESCE(SUM(tax_cents),0) AS tax
     FROM sales WHERE status = 'COMPLETED' AND created_at::date >= $1::date`,
    [startDate],
  );
  const marginRow = await queryOne<any>(
    q,
    `SELECT COALESCE(SUM(s.subtotal_cents),0)
            - CAST(ROUND(COALESCE(SUM((si.qty_milli * si.factor_milli / 1000.0) * (si.cost_micros / 10000.0)), 0)) AS BIGINT) AS margin
     FROM sales s JOIN sale_items si ON si.sale_id = s.id
     WHERE s.status = 'COMPLETED' AND s.created_at::date >= $1::date`,
    [startDate],
  );
  const purchasesRow = await queryOne<any>(
    q,
    "SELECT COALESCE(SUM(total_cents),0) AS total FROM purchases WHERE received_at::date >= $1::date",
    [startDate],
  );
  const inventoryRow = await queryOne<any>(
    q,
    `SELECT COALESCE(CAST(ROUND(SUM(sb.qty_milli * pu.cost_micros / 1000.0) / 10000.0) AS BIGINT),0) AS value
     FROM stock_balances sb
     JOIN product_units pu ON pu.product_id = sb.product_id AND pu.is_default = 1
     WHERE sb.warehouse_id = $1`,
    [warehouseId],
  );
  const receivablesRow = await queryOne<any>(
    q,
    `SELECT COALESCE((SELECT SUM(sp.amount_cents) FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
                       WHERE s.status = 'COMPLETED' AND sp.method = 'FIADO'),0)
          - COALESCE((SELECT SUM(amount_cents) FROM credit_payments),0) AS total`,
  );
  const payablesRow = await queryOne<any>(
    q,
    "SELECT COALESCE(SUM(total_cents),0) - COALESCE((SELECT SUM(amount_cents) FROM purchase_payments),0) AS total FROM purchases",
  );

  const salesByDay = await query<any>(
    q,
    `WITH RECURSIVE days(d) AS (
         SELECT $1::date
         UNION ALL
         SELECT d + 1 FROM days WHERE d < current_date
     )
     SELECT to_char(days.d, 'YYYY-MM-DD') AS date, COUNT(s.id) AS count,
            COALESCE(SUM(s.total_cents),0) AS total
     FROM days
     LEFT JOIN sales s ON s.created_at::date = days.d AND s.status = 'COMPLETED'
     GROUP BY days.d ORDER BY days.d`,
    [startDate],
  );
  const byPayment = await query<any>(
    q,
    `SELECT sp.method, COALESCE(SUM(sp.amount_cents),0) AS total, COUNT(*) AS count
     FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
     WHERE s.status = 'COMPLETED' AND s.created_at::date >= $1::date
     GROUP BY sp.method ORDER BY SUM(sp.amount_cents) DESC`,
    [startDate],
  );
  const topProducts = await query<any>(
    q,
    `SELECT p.name, p.sku,
            COALESCE(SUM(si.qty_milli * si.factor_milli / 1000),0) AS qty,
            COALESCE(SUM(si.total_cents),0) AS revenue,
            COALESCE(SUM(si.total_cents - si.tax_cents),0)
              - CAST(ROUND(COALESCE(SUM((si.qty_milli * si.factor_milli / 1000.0) * (si.cost_micros / 10000.0)),0)) AS BIGINT) AS margin
     FROM sale_items si
     JOIN products p ON p.id = si.product_id
     JOIN sales s ON s.id = si.sale_id
     WHERE s.status = 'COMPLETED' AND s.created_at::date >= $1::date
     GROUP BY p.id ORDER BY revenue DESC LIMIT 15`,
    [startDate],
  );
  const lowStock = await query<any>(
    q,
    `SELECT p.id, p.name, p.sku, u.code AS unit, COALESCE(sb.qty_milli,0) AS qty, p.min_stock_milli AS min_qty
     FROM products p
     JOIN units u ON u.id = p.base_unit_id
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     WHERE p.deleted_at IS NULL
       AND (COALESCE(sb.qty_milli,0) <= 0
            OR (p.min_stock_milli > 0 AND COALESCE(sb.qty_milli,0) <= p.min_stock_milli))
     ORDER BY COALESCE(sb.qty_milli,0) ASC, p.name LIMIT 50`,
    [warehouseId],
  );
  const byCashier = await query<any>(
    q,
    `SELECT COALESCE(s.user_id,'') AS user_id, COALESCE(u.full_name,'Sin cajero') AS name,
            COUNT(*) AS count, COALESCE(SUM(s.total_cents),0) AS total
     FROM sales s LEFT JOIN users u ON u.id = s.user_id
     WHERE s.status = 'COMPLETED' AND s.created_at::date >= $1::date
     GROUP BY s.user_id, u.full_name
     ORDER BY SUM(s.total_cents) DESC`,
    [startDate],
  );
  const byHour = await query<any>(
    q,
    `SELECT CAST(EXTRACT(HOUR FROM created_at) AS INTEGER) AS hour, COUNT(*) AS count,
            COALESCE(SUM(total_cents),0) AS total
     FROM sales
     WHERE status = 'COMPLETED' AND created_at::date >= $1::date
     GROUP BY hour ORDER BY hour`,
    [startDate],
  );
  const deadStock = await query<any>(
    q,
    `SELECT p.id, p.name, p.sku, sb.qty_milli,
            CAST(ROUND(sb.qty_milli * pu.cost_micros / 1000.0 / 10000.0) AS BIGINT) AS value,
            (SELECT MAX(created_at) FROM inventory_movements im WHERE im.product_id = p.id) AS last_movement
     FROM products p
     JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     JOIN product_units pu ON pu.product_id = p.id AND pu.is_default = 1
     WHERE p.deleted_at IS NULL AND sb.qty_milli > 0
       AND (
         (SELECT MAX(created_at) FROM inventory_movements im WHERE im.product_id = p.id) IS NULL
         OR (SELECT MAX(created_at) FROM inventory_movements im WHERE im.product_id = p.id)::date
            < current_date - 45
       )
     ORDER BY (sb.qty_milli * pu.cost_micros) DESC
     LIMIT 50`,
    [warehouseId],
  );
  const expiring = await query<any>(
    q,
    `SELECT p.id, p.name, p.sku, u.code AS unit, COALESCE(sb.qty_milli,0) AS qty,
            p.expires_at::text AS expires,
            CAST(p.expires_at - current_date AS INTEGER) AS days_left
     FROM products p
     JOIN units u ON u.id = p.base_unit_id
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.warehouse_id = $1
     WHERE p.deleted_at IS NULL AND p.expires_at IS NOT NULL
       AND COALESCE(sb.qty_milli,0) > 0
       AND p.expires_at <= current_date + 30
     ORDER BY p.expires_at ASC
     LIMIT 100`,
    [warehouseId],
  );

  const salesTotal = Number(totals?.total ?? 0);
  const salesCount = Number(totals?.count ?? 0);
  return {
    days,
    salesTotalCents: salesTotal,
    salesCount,
    avgTicketCents: salesCount > 0 ? Math.trunc(salesTotal / salesCount) : 0,
    taxCents: Number(totals?.tax ?? 0),
    marginCents: Number(marginRow?.margin ?? 0),
    purchasesTotalCents: Number(purchasesRow?.total ?? 0),
    inventoryValueCents: Number(inventoryRow?.value ?? 0),
    receivablesCents: Number(receivablesRow?.total ?? 0),
    payablesCents: Number(payablesRow?.total ?? 0),
    salesByDay: salesByDay.map((row) => ({
      date: row.date,
      count: Number(row.count),
      totalCents: Number(row.total),
    })),
    byPayment: byPayment.map((row) => ({
      method: row.method,
      amountCents: Number(row.total),
      count: Number(row.count),
    })),
    topProducts: topProducts.map((row) => ({
      name: row.name,
      sku: row.sku,
      qtyMilli: Number(row.qty),
      revenueCents: Number(row.revenue),
      marginCents: Number(row.margin),
    })),
    lowStock: lowStock.map((row) => ({
      productId: row.id,
      name: row.name,
      sku: row.sku,
      unit: row.unit,
      stockMilli: Number(row.qty),
      minStockMilli: Number(row.min_qty),
    })),
    byCashier: byCashier.map((row) => ({
      userId: row.user_id,
      name: row.name,
      count: Number(row.count),
      totalCents: Number(row.total),
    })),
    byHour: byHour.map((row) => ({
      hour: Number(row.hour),
      count: Number(row.count),
      totalCents: Number(row.total),
    })),
    deadStock: deadStock.map((row) => ({
      productId: row.id,
      name: row.name,
      sku: row.sku,
      stockMilli: Number(row.qty_milli),
      valueCents: Number(row.value),
      lastMovementAt: row.last_movement ? new Date(row.last_movement).toISOString() : null,
    })),
    expiring: expiring.map((row) => ({
      productId: row.id,
      name: row.name,
      sku: row.sku,
      unit: row.unit,
      stockMilli: Number(row.qty),
      expiresAt: String(row.expires).slice(0, 10),
      daysLeft: Number(row.days_left),
    })),
  };
}

export async function listKardex(
  q: Queryable,
  user: UserInfo,
  queryText: string,
  limitArg: number,
): Promise<KardexRow[]> {
  requirePermission(user, "reports.view");
  const search = queryText.trim();
  const like = `%${search}%`;
  const limit = Math.min(200, Math.max(1, limitArg || 80));
  const rows = await query<any>(
    q,
    `SELECT im.id, im.created_at, im.movement_type, p.name AS product_name, im.qty_milli,
            im.unit_cost_micros, im.reference_type, im.reference_id, im.notes
     FROM inventory_movements im JOIN products p ON p.id = im.product_id
     WHERE ($1 = '' OR p.name ILIKE $2 OR p.sku ILIKE $2)
     ORDER BY im.created_at DESC LIMIT $3`,
    [search, like, limit],
  );
  return rows.map((row) => ({
    id: row.id,
    createdAt: new Date(row.created_at).toISOString(),
    movementType: row.movement_type,
    productName: row.product_name,
    qtyMilli: Number(row.qty_milli),
    unitCostMicros: Number(row.unit_cost_micros),
    referenceType: row.reference_type,
    referenceId: row.reference_id,
    notes: row.notes,
  }));
}

// --------------------------------------------------------------- configuración / auditoría / Yape

const PUBLIC_SETTING_KEYS = [
  "company.name",
  "company.legal_name",
  "company.tax_id",
  "company.address",
  "company.phone",
  "ticket.header",
  "ticket.footer",
  "ticket.width_mm",
  "yape.phone",
];

export async function getSettings(q: Queryable, user: UserInfo): Promise<SettingEntry[]> {
  if (hasPermission(user, "settings.manage")) {
    const rows = await query<any>(
      q,
      "SELECT key, value FROM settings WHERE key NOT LIKE 'session.%' AND key NOT LIKE 'login.%' ORDER BY key",
    );
    // El QR ahora vive en yape.qr_data_url (texto): se expone solo a quien
    // administra; el get_yape_qr cubre a los demás.
    return rows.map((row) => ({ key: row.key, value: row.value }));
  }
  const rows = await query<any>(
    q,
    "SELECT key, value FROM settings WHERE key = ANY($1) ORDER BY key",
    [PUBLIC_SETTING_KEYS],
  );
  return rows.map((row) => ({ key: row.key, value: row.value }));
}

const ALLOWED_PREFIXES = ["company.", "tax.", "ticket.", "sunat.", "inventory.", "yape."];

export async function saveSettings(
  q: Queryable,
  user: UserInfo,
  entries: SettingEntry[],
): Promise<SettingEntry[]> {
  requirePermission(user, "settings.manage");
  for (const entry of entries) {
    if (entry.key === "sunat.series_boleta" || entry.key === "sunat.series_factura") {
      const value = entry.value.trim();
      const valid =
        value.length === 4 &&
        /^[A-Z]$/.test(value[0]) &&
        /^\d{3}$/.test(value.slice(1));
      if (!valid) {
        throw new Error(
          `La serie «${value}» no es válida: usa 4 caracteres como B001 (letra + 3 números).`,
        );
      }
    }
    if (!ALLOWED_PREFIXES.some((prefix) => entry.key.startsWith(prefix))) {
      throw new Error(`Clave de configuración no permitida: ${entry.key}`);
    }
    await setSetting(q, entry.key, entry.value.trim());
  }
  await audit(q, user.id, "SETTINGS_UPDATED", "settings", "", {
    keys: entries.map((entry) => entry.key),
  });
  return getSettings(q, user);
}

export async function listAuditLog(
  q: Queryable,
  user: UserInfo,
  queryText: string,
  limitArg: number,
  offsetArg: number,
): Promise<AuditLogRow[]> {
  requireAnyPermission(user, ["users.manage", "settings.manage"]);
  const search = queryText.trim();
  const like = `%${search}%`;
  const limit = Math.min(200, Math.max(1, limitArg || 50));
  const offset = Math.max(0, offsetArg || 0);
  const rows = await query<any>(
    q,
    `SELECT a.id, a.created_at, u.full_name AS user_name, a.action, a.entity, a.entity_id, a.after_json
     FROM audit_log a
     LEFT JOIN users u ON u.id = a.user_id
     WHERE ($1 = '' OR a.action ILIKE $2 OR a.entity ILIKE $2 OR a.entity_id ILIKE $2 OR u.full_name ILIKE $2)
     ORDER BY a.created_at DESC, a.seq DESC
     LIMIT $3 OFFSET $4`,
    [search, like, limit, offset],
  );
  return rows.map((row) => ({
    id: row.id,
    createdAt: new Date(row.created_at).toISOString(),
    userName: row.user_name,
    action: row.action,
    entity: row.entity,
    entityId: row.entity_id,
    afterJson: row.after_json,
  }));
}

export async function getYapeQr(q: Queryable): Promise<string | null> {
  const dataUrl = await getSetting(q, "yape.qr_data_url");
  return dataUrl.trim() ? dataUrl : null;
}

export async function setYapeQrData(
  q: Queryable,
  user: UserInfo,
  dataUrl: string,
): Promise<string> {
  requirePermission(user, "settings.manage");
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(dataUrl)) {
    throw new Error("La imagen del QR debe ser PNG, JPG o WebP.");
  }
  if (dataUrl.length > 7_000_000) {
    throw new Error("La imagen del QR debe pesar como máximo 5 MB.");
  }
  await setSetting(q, "yape.qr_data_url", dataUrl);
  await audit(q, user.id, "YAPE_QR_UPDATED", "settings", "yape.qr_data_url", {});
  return dataUrl;
}

export async function clearYapeQr(q: Queryable, user: UserInfo): Promise<void> {
  requirePermission(user, "settings.manage");
  await setSetting(q, "yape.qr_data_url", "");
  await audit(q, user.id, "YAPE_QR_CLEARED", "settings", "yape.qr_data_url", {});
}
