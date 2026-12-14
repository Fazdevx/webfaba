import { getPool } from "../../../lib/db";
import { requirePermission, sessionUser } from "../../../lib/auth";
import { jsonError } from "../../../lib/authRoutes";
import * as catalog from "../../../lib/services/catalog";
import * as sales from "../../../lib/services/sales";
import * as inv from "../../../lib/services/inventory";
import * as ops from "../../../lib/services/operations";
import * as sunat from "../../../lib/services/sunat";
import type { UserInfo } from "../../../types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Args = Record<string, any>;

function aStr(args: Args, key: string): string {
  const value = args[key];
  return value === null || value === undefined ? "" : String(value);
}
function aOptStr(args: Args, key: string): string | null {
  const value = args[key];
  return value === null || value === undefined ? null : String(value);
}
function aNum(args: Args, key: string, fallback: number): number {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
function aOptNum(args: Args, key: string): number | null {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function aBool(args: Args, key: string, fallback: boolean): boolean {
  const value = args[key];
  return typeof value === "boolean" ? value : fallback;
}

async function dispatch(user: UserInfo, cmd: string, args: Args): Promise<unknown> {
  const q = getPool();
  switch (cmd) {
    // Catálogo / resumen
    case "get_dashboard_stats":
      return catalog.getDashboardStats(q, user);
    case "list_products":
      return catalog.listProducts(q, user, aOptStr(args, "query"), aOptNum(args, "limit"), aOptNum(args, "offset"), {
        categoryId: aOptStr(args, "categoryId"),
        brand: aOptStr(args, "brand"),
        stockFilter: aOptStr(args, "stockFilter"),
        expiryFilter: aOptStr(args, "expiryFilter"),
        sort: aOptStr(args, "sort"),
      });
    case "list_product_filter_options":
      return catalog.listProductFilterOptions(q, user);
    case "find_product_by_barcode":
      return catalog.findProductByBarcode(q, user, aStr(args, "barcode"));

    // POS / ventas / caja
    case "search_pos_products":
      return sales.searchPosProducts(q, user, aOptStr(args, "query"), aOptNum(args, "limit"));
    case "find_pos_product_by_barcode":
      return sales.findPosProductByBarcode(q, user, aStr(args, "barcode"));
    case "create_sale": {
      const result = await sales.createSale(user, args.input);
      void sunat.maybeAutoSendSunatForSale(result.id);
      return result;
    }
    case "list_sales":
      return sales.listSales(q, user, aOptStr(args, "scope"), aOptStr(args, "status"), aOptStr(args, "query"), aOptNum(args, "limit"), aOptNum(args, "offset"));
    case "get_sale_detail":
      return sales.getSaleDetail(q, user, aStr(args, "saleId"));
    case "cancel_sale":
      return sales.cancelSale(user, aStr(args, "saleId"), aStr(args, "reason"), aOptStr(args, "supervisorPin"));
    case "get_open_cash_session":
      return sales.getOpenCashSession(q, user);
    case "get_cash_session_detail":
      return sales.getCashSessionDetail(q, user, aStr(args, "sessionId"));
    case "open_cash_session":
      return sales.openCashSession(user, aNum(args, "openingCents", 0), aOptStr(args, "notes"));
    case "add_cash_movement":
      return sales.addCashMovement(user, aStr(args, "movementType"), aNum(args, "amountCents", 0), aOptStr(args, "reason"));
    case "close_cash_session":
      return sales.closeCashSession(user, aNum(args, "countedCents", 0), aNum(args, "countedYapeCents", 0), aOptStr(args, "notes"));
    case "list_cash_sessions":
      return sales.listCashSessions(q, user, aOptNum(args, "limit"));

    // Borradores
    case "save_pos_draft":
      return sales.savePosDraft(user, args.input);
    case "list_pos_drafts":
      return sales.listPosDrafts(q, user);
    case "get_pos_draft":
      return sales.getPosDraft(q, user, aStr(args, "draftId"));
    case "delete_pos_draft":
      await sales.deletePosDraft(q, user, aStr(args, "draftId"));
      return null;

    // Productos / inventario
    case "get_product_edit":
      return catalog.getProductEdit(q, user, aStr(args, "productId"));
    case "save_product":
      return catalog.saveProduct(q, user, args.input);
    case "adjust_stock":
      return catalog.adjustStock(q, user, aStr(args, "productId"), aNum(args, "countedMilli", 0), aOptStr(args, "reason"));
    case "get_inventory_summary":
      return inv.getInventorySummary(q, user);
    case "list_inventory":
      return inv.listInventory(q, user, aStr(args, "query"), aOptStr(args, "filter") ?? "all", aNum(args, "limit", 50), aNum(args, "offset", 0));
    case "get_daily_count_plan":
      return inv.getDailyCountPlan(q, user, aOptStr(args, "date"));
    case "get_my_daily_count_plan":
      return inv.getMyDailyCountPlan(q, user, aOptStr(args, "date"));
    case "record_daily_count":
      return inv.recordDailyCount(user, aStr(args, "productId"), aNum(args, "countedMilli", 0), aOptStr(args, "date"));
    case "generate_daily_inventory":
      return inv.generateDailyInventory(user, aOptStr(args, "date"), aBool(args, "regenerate", false));
    case "list_daily_inventories":
      return inv.listDailyInventories(q, user, aNum(args, "limit", 30));
    case "get_daily_inventory":
      return inv.getDailyInventory(q, user, aStr(args, "date"), aStr(args, "query"), aNum(args, "limit", 100), aNum(args, "offset", 0));
    case "export_daily_inventory_csv":
      return inv.exportDailyInventoryCsv(q, user, aStr(args, "date"));
    case "ensure_daily_close":
      return inv.ensureDailyClose(user);

    // Compras / clientes
    case "create_purchase":
      return ops.createPurchase(user, args.input);
    case "list_purchases":
      return ops.listPurchases(q, user, aOptNum(args, "limit"));
    case "get_purchase_detail":
      return ops.getPurchaseDetail(q, user, aStr(args, "purchaseId"));
    case "add_purchase_payment":
      return ops.addPurchasePayment(user, aStr(args, "purchaseId"), aNum(args, "amountCents", 0), aStr(args, "method"), aOptStr(args, "reference"));
    case "list_suppliers":
      return ops.listSuppliers(q, user);
    case "list_customers":
      return ops.listCustomers(q, user);
    case "create_customer":
      return ops.createCustomer(q, user, args.input);
    case "record_credit_payment":
      return ops.recordCreditPayment(q, user, aStr(args, "customerId"), aNum(args, "amountCents", 0), aStr(args, "method"), aOptStr(args, "notes"));
    case "list_credit_payments":
      return ops.listCreditPayments(q, user, aStr(args, "customerId"));

    // Reportes / auditoría
    case "get_reports":
      return ops.getReports(q, user, aNum(args, "days", 30));
    case "list_kardex":
      return ops.listKardex(q, user, aStr(args, "query"), aNum(args, "limit", 80));
    case "list_audit_log":
      return ops.listAuditLog(q, user, aStr(args, "query"), aNum(args, "limit", 50), aNum(args, "offset", 0));

    // Configuración / seguridad
    case "get_settings":
      return ops.getSettings(q, user);
    case "save_settings":
      return ops.saveSettings(q, user, args.entries);
    case "change_my_password":
      await ops.changePassword(q, user, aStr(args, "currentPassword"), aStr(args, "newPassword"));
      return null;
    case "set_my_pin":
      await ops.setMyPin(q, user, aStr(args, "currentPassword"), aStr(args, "newPin"));
      return null;
    case "clear_my_pin":
      await ops.clearMyPin(q, user, aStr(args, "currentPassword"));
      return null;
    case "list_users":
      return ops.listUsers(q, user);
    case "create_user":
      return ops.createUser(q, user, args.input);
    case "set_user_active":
      await ops.setUserActive(q, user, aStr(args, "userId"), aBool(args, "active", true));
      return null;

    // Respaldos: en la nube los gestiona Supabase (PITR/Backups del panel).
    case "create_backup":
      requirePermission(user, "settings.manage");
      throw new Error("Los respaldos los gestiona Supabase (Panel → Database → Backups).");
    case "list_backups":
      requirePermission(user, "settings.manage");
      return [];
    case "restore_backup":
      requirePermission(user, "settings.manage");
      throw new Error("La restauración se hace desde el panel de Supabase (Database → Backups).");

    // Yape
    case "get_yape_qr":
      return ops.getYapeQr(q);
    case "set_yape_qr":
      return ops.setYapeQrData(q, user, aStr(args, "dataUrl"));
    case "clear_yape_qr":
      await ops.clearYapeQr(q, user);
      return null;

    // SUNAT
    case "list_sunat_documents":
      return sunat.listSunatDocuments(q, user, aOptNum(args, "limit"));
    case "retry_sunat_document":
      requirePermission(user, "settings.manage");
      return sunat.retrySunatDocument(q, aStr(args, "documentId"));
    case "get_sunat_payload":
      return sunat.getSunatPayload(q, user, aStr(args, "documentId"));
    case "retry_sunat_credit_note":
      requirePermission(user, "settings.manage");
      return sunat.retrySunatCreditNote(q, aStr(args, "documentId"));
    case "get_sunat_credit_payload":
      return sunat.getSunatCreditPayload(q, user, aStr(args, "documentId"));
    case "retry_pending_sunat":
      return sunat.retryPendingSunat(q, 15);

    default:
      throw new Error(`Comando desconocido: ${cmd}`);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ cmd: string }> },
) {
  const { cmd } = await params;
  const user = await sessionUser(getPool()).catch(() => null);
  if (!user) {
    return jsonError("Tu sesión expiró. Inicia sesión nuevamente.", 401);
  }
  let args: Args = {};
  try {
    args = (await request.json().catch(() => ({}))) as Args;
  } catch {
    args = {};
  }
  try {
    const result = await dispatch(user, cmd, args ?? {});
    return Response.json(result ?? null);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.includes("no tiene el permiso") || message.includes("no tiene permiso")
      ? 403
      : message.includes("sesión expiró")
        ? 401
        : 400;
    return jsonError(message, status);
  }
}
