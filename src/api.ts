/**
 * Transporte web (Next.js): todas las llamadas van a POST /api/:cmd con
 * cookie de sesión httpOnly. Las firmas son las mismas que en escritorio.
 */
export const isTauri = false;

async function fetchJson(path: string, body?: unknown): Promise<any> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(
      "El servidor no responde como se esperaba. Revisa tu conexión e inténtalo de nuevo.",
    );
  }
  if (!response.ok) {
    throw new Error(json?.error ?? response.statusText);
  }
  return json;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return (await fetchJson(`/api/${cmd}`, args ?? {})) as T;
}
import type {
  AuditLogRow,
  BackupRow,
  CashSessionDetail,
  CashSessionRow,
  CreateCustomerInput,
  CreatePurchaseInput,
  CreateSaleInput,
  CreditPaymentRow,
  CustomerRow,
  DailyCloseResult,
  DailyCountPlan,
  DailyCountResult,
  DailyInventoryPage,
  DailyInventoryRow,
  DashboardStats,
  ImportSummary,
  InventoryPage,
  InventorySummary,
  KardexRow,
  PosDraftDetail,
  PosDraftInput,
  PosDraftRow,
  ListProductsFilters,
  PosProduct,
  Product,
  ProductEditDetail,
  ProductFilterOptions,
  ProductPage,
  PurchaseDetail,
  PurchaseRow,
  ReportsData,
  SaleDetail,
  SalePage,
  SaleResult,
  SaveProductInput,
  SettingEntry,
  SunatDocRow,
  SunatRetrySummary,
  SupplierRow,
  UserInfo,
  UserRow,
} from "./types";

export function getDashboardStats() {
  return invoke<DashboardStats>("get_dashboard_stats");
}

export function listProducts(query: string, limit = 50, offset = 0, filters?: ListProductsFilters) {
  return invoke<ProductPage>("list_products", {
    query,
    limit,
    offset,
    categoryId: filters?.categoryId ?? null,
    brand: filters?.brand ?? null,
    stockFilter: filters?.stockFilter ?? "all",
    expiryFilter: filters?.expiryFilter ?? "all",
    sort: filters?.sort ?? "name",
  });
}

export function listProductFilterOptions() {
  return invoke<ProductFilterOptions>("list_product_filter_options");
}

export function findProductByBarcode(barcode: string) {
  return invoke<Product | null>("find_product_by_barcode", { barcode });
}

export async function importProductsFromExcelFile(file: File): Promise<ImportSummary> {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch("/api/import_products_from_excel", {
    method: "POST",
    credentials: "include",
    body: form,
  });
  const text = await response.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(text || response.statusText);
  }
  if (!response.ok) {
    throw new Error(json?.error ?? response.statusText);
  }
  return json as ImportSummary;
}

// ------------------------------------------------------------------ Punto de venta

export function searchPosProducts(query: string, limit = 24) {
  return invoke<PosProduct[]>("search_pos_products", { query, limit });
}

export function findPosProductByBarcode(barcode: string) {
  return invoke<PosProduct | null>("find_pos_product_by_barcode", { barcode });
}

export function createSale(input: CreateSaleInput) {
  return invoke<SaleResult>("create_sale", { input });
}

// ----------------------------------------------------------------------- Ventas

export function listSales(params: {
  scope?: "today" | "all";
  status?: string;
  query?: string;
  limit?: number;
  offset?: number;
}) {
  return invoke<SalePage>("list_sales", {
    scope: params.scope ?? "today",
    status: params.status ?? "",
    query: params.query ?? "",
    limit: params.limit ?? 30,
    offset: params.offset ?? 0,
  });
}

export function getSaleDetail(saleId: string) {
  return invoke<SaleDetail>("get_sale_detail", { saleId });
}

export function cancelSale(saleId: string, reason: string, supervisorPin?: string) {
  return invoke<SaleDetail>("cancel_sale", {
    saleId,
    reason,
    supervisorPin: supervisorPin?.trim() ? supervisorPin.trim() : null,
  });
}

// ------------------------------------------------------------------------- Caja

export function getOpenCashSession() {
  return invoke<CashSessionDetail | null>("get_open_cash_session");
}

export function getCashSessionDetail(sessionId: string) {
  return invoke<CashSessionDetail>("get_cash_session_detail", { sessionId });
}

export function openCashSession(openingCents: number, notes?: string) {
  return invoke<CashSessionDetail>("open_cash_session", {
    openingCents,
    notes: notes ?? null,
  });
}

export function addCashMovement(
  movementType: "IN" | "OUT",
  amountCents: number,
  reason?: string,
) {
  return invoke<CashSessionDetail>("add_cash_movement", {
    movementType,
    amountCents,
    reason: reason ?? null,
  });
}

export function closeCashSession(countedCents: number, countedYapeCents: number, notes?: string) {
  return invoke<CashSessionDetail>("close_cash_session", {
    countedCents,
    countedYapeCents,
    notes: notes ?? null,
  });
}

export function listCashSessions(limit = 20) {
  return invoke<CashSessionRow[]>("list_cash_sessions", { limit });
}

// ------------------------------------------------------------------ Autenticación

export async function login(username: string, password: string): Promise<UserInfo> {
  const data = await fetchJson("/api/auth/login", { username, password });
  return data.user as UserInfo;
}
export async function loginWithPin(pin: string): Promise<UserInfo> {
  const data = await fetchJson("/api/auth/pin", { pin });
  return data.user as UserInfo;
}
export async function logout(): Promise<void> {
  try {
    await fetchJson("/api/auth/logout", {});
  } catch {
    // La cookie se limpia en el servidor; si falla, la sesión igual muere al expirar.
  }
}
export async function getSession(): Promise<UserInfo | null> {
  try {
    return (await fetchJson("/api/auth/me", {})) as UserInfo;
  } catch {
    return null;
  }
}
export function changeMyPassword(currentPassword: string, newPassword: string) {
  return invoke<void>("change_my_password", { currentPassword, newPassword });
}
export function setMyPin(currentPassword: string, newPin: string) {
  return invoke<void>("set_my_pin", { currentPassword, newPin });
}
export function clearMyPin(currentPassword: string) {
  return invoke<void>("clear_my_pin", { currentPassword });
}
export function listUsers() {
  return invoke<UserRow[]>("list_users");
}
export function createUser(input: { username: string; fullName: string; password: string; roleCode: string }) {
  return invoke<UserInfo>("create_user", { input });
}
export function setUserActive(userId: string, active: boolean) {
  return invoke<void>("set_user_active", { userId, active });
}

// ------------------------------------------------------------- Productos (CRUD)

export function getProductEdit(productId: string) {
  return invoke<ProductEditDetail>("get_product_edit", { productId });
}
export function saveProduct(input: SaveProductInput) {
  return invoke<ProductEditDetail>("save_product", { input });
}
export function adjustStock(productId: string, countedMilli: number, reason?: string) {
  return invoke<ProductEditDetail>("adjust_stock", {
    productId,
    countedMilli,
    reason: reason ?? null,
  });
}

// ---------------------------------------------------------------------- Compras

export function createPurchase(input: CreatePurchaseInput) {
  return invoke<PurchaseDetail>("create_purchase", { input });
}
export function listPurchases(limit = 30) {
  return invoke<PurchaseRow[]>("list_purchases", { limit });
}
export function getPurchaseDetail(purchaseId: string) {
  return invoke<PurchaseDetail>("get_purchase_detail", { purchaseId });
}
export function listSuppliers() {
  return invoke<SupplierRow[]>("list_suppliers");
}
export function addPurchasePayment(purchaseId: string, amountCents: number, method: string, reference?: string) {
  return invoke<PurchaseDetail>("add_purchase_payment", {
    purchaseId,
    amountCents,
    method,
    reference: reference ?? null,
  });
}

// ----------------------------------------------------------------- Clientes / fiado

export function listCustomers() {
  return invoke<CustomerRow[]>("list_customers");
}
export function createCustomer(input: CreateCustomerInput) {
  return invoke<CustomerRow>("create_customer", { input });
}
export function recordCreditPayment(customerId: string, amountCents: number, method: string, notes?: string) {
  return invoke<CustomerRow>("record_credit_payment", {
    customerId,
    amountCents,
    method,
    notes: notes ?? null,
  });
}
export function listCreditPayments(customerId: string) {
  return invoke<CreditPaymentRow[]>("list_credit_payments", { customerId });
}

// ----------------------------------------------------------------------- Reportes

export function getReports(days = 30) {
  return invoke<ReportsData>("get_reports", { days });
}
export function listKardex(query: string, limit = 80) {
  return invoke<KardexRow[]>("list_kardex", { query, limit });
}

// ---------------------------------------------------------------- Configuración

export function getSettings() {
  return invoke<SettingEntry[]>("get_settings");
}
export function saveSettings(entries: SettingEntry[]) {
  return invoke<SettingEntry[]>("save_settings", { entries });
}
export function listSunatDocuments(limit = 50) {
  return invoke<SunatDocRow[]>("list_sunat_documents", { limit });
}
export function retrySunatDocument(documentId: string) {
  return invoke<SunatDocRow>("retry_sunat_document", { documentId });
}
export function getSunatPayload(documentId: string) {
  return invoke<string>("get_sunat_payload", { documentId });
}
export function createBackup() {
  return invoke<BackupRow>("create_backup");
}
export function listBackups() {
  return invoke<BackupRow[]>("list_backups");
}
export function restoreBackup(fileName: string) {
  return invoke<string>("restore_backup", { fileName });
}
// ---------------------------------------------------------------------- Inventario

export function getInventorySummary() {
  return invoke<InventorySummary>("get_inventory_summary");
}
export function listInventory(params: { query?: string; filter?: string; limit?: number; offset?: number }) {
  return invoke<InventoryPage>("list_inventory", {
    query: params.query ?? "",
    filter: params.filter ?? "all",
    limit: params.limit ?? 40,
    offset: params.offset ?? 0,
  });
}
export function getDailyCountPlan(date: string) {
  return invoke<DailyCountPlan>("get_daily_count_plan", { date });
}
export function getMyDailyCountPlan(date: string) {
  return invoke<DailyCountPlan>("get_my_daily_count_plan", { date });
}
export function recordDailyCount(productId: string, countedMilli: number, date: string) {
  return invoke<DailyCountResult>("record_daily_count", { productId, countedMilli, date });
}
export function generateDailyInventory(date: string, regenerate = false) {
  return invoke<DailyInventoryRow>("generate_daily_inventory", { date, regenerate });
}
export function listDailyInventories(limit = 30) {
  return invoke<DailyInventoryRow[]>("list_daily_inventories", { limit });
}
export function getDailyInventory(date: string, query = "", limit = 50, offset = 0) {
  return invoke<DailyInventoryPage>("get_daily_inventory", { date, query, limit, offset });
}
export function ensureDailyClose() {
  return invoke<DailyCloseResult>("ensure_daily_close");
}
export function exportDailyInventoryCsv(date: string) {
  return invoke<string>("export_daily_inventory_csv", { date });
}
// ------------------------------------------------------------- Borradores del POS

export function savePosDraft(input: PosDraftInput) {
  return invoke<PosDraftDetail>("save_pos_draft", { input });
}
export function listPosDrafts() {
  return invoke<PosDraftRow[]>("list_pos_drafts");
}
export function getPosDraft(draftId: string) {
  return invoke<PosDraftDetail>("get_pos_draft", { draftId });
}
export function deletePosDraft(draftId: string) {
  return invoke<void>("delete_pos_draft", { draftId });
}

// ------------------------------------------------------------------------- QR Yape

export function getYapeQr() {
  return invoke<string | null>("get_yape_qr");
}
export function setYapeQr(dataUrl: string) {
  return invoke<string>("set_yape_qr", { dataUrl });
}
export function clearYapeQr() {
  return invoke<void>("clear_yape_qr");
}
// ------------------------------------------------------------------ Auditoría / SUNAT auto

export function listAuditLog(query = "", limit = 50, offset = 0) {
  return invoke<AuditLogRow[]>("list_audit_log", { query, limit, offset });
}
export function retrySunatCreditNote(documentId: string) {
  return invoke<SunatDocRow>("retry_sunat_credit_note", { documentId });
}
export function getSunatCreditPayload(documentId: string) {
  return invoke<string>("get_sunat_credit_payload", { documentId });
}
export function retryPendingSunat() {
  return invoke<SunatRetrySummary>("retry_pending_sunat");
}