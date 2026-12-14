export type Product = {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  brand: string | null;
  unit: string;
  barcode: string | null;
  salePriceCents: number;
  costMicros: number;
  stockMilli: number;
  minStockMilli: number;
  marginBps: number | null;
  reviewRequired: boolean;
  expiresAt: string | null;
};

export type ProductPage = {
  items: Product[];
  total: number;
  limit: number;
  offset: number;
};

export type ProductStockFilter = "all" | "in" | "low" | "out" | "negative";
export type ProductExpiryFilter = "all" | "expired" | "soon" | "valid" | "none";
export type ProductSort = "name" | "expiry" | "stockAsc" | "priceDesc" | "priceAsc";

export type ListProductsFilters = {
  categoryId?: string | null;
  brand?: string | null;
  stockFilter?: ProductStockFilter | string | null;
  expiryFilter?: ProductExpiryFilter | string | null;
  sort?: ProductSort | string | null;
};

export type ProductCategoryFilterOption = {
  id: string;
  label: string;
  productCount: number;
  isParent: boolean;
};

export type ProductBrandFilterOption = {
  name: string;
  productCount: number;
};

export type ProductFilterCounts = {
  total: number;
  outOfStock: number;
  lowStock: number;
  negativeStock: number;
  expired: number;
  expiringSoon: number;
  noExpiry: number;
};

export type ProductFilterOptions = {
  categories: ProductCategoryFilterOption[];
  brands: ProductBrandFilterOption[];
  counts: ProductFilterCounts;
};

export type ImportIssue = {
  row: number;
  level: "error" | "warning" | string;
  message: string;
  product: string | null;
};

export type ImportSummary = {
  importId: string;
  fileName: string;
  fileHash: string;
  totalRows: number;
  imported: number;
  updated: number;
  skipped: number;
  errorCount: number;
  warningCount: number;
  issues: ImportIssue[];
  durationMs: number;
  inventoryValueCents: number;
};

export type ImportSummaryLite = {
  id: string;
  fileName: string;
  totalRows: number;
  importedCount: number;
  updatedCount: number;
  warningCount: number;
  errorCount: number;
  status: string;
  createdAt: string;
};

export type DashboardStats = {
  products: number;
  categories: number;
  brands: number;
  outOfStock: number;
  lowStock: number;
  reviewRequired: number;
  inventoryValueCents: number;
  stockUnitsMilli: number;
  salesTodayCents: number;
  expiredProducts: number;
  expiringProducts: number;
  currency: string;
  lastImport: ImportSummaryLite | null;
};

export type PageKey =
  | "dashboard"
  | "products"
  | "inventory"
  | "myInventory"
  | "import"
  | "pos"
  | "sales"
  | "purchases"
  | "customers"
  | "cash"
  | "reports"
  | "settings";

export type PosUnit = {
  id: string;
  name: string;
  factorMilli: number;
  priceCents: number;
  costMicros: number;
  isDefault: boolean;
};

export type PosProduct = {
  id: string;
  sku: string;
  name: string;
  barcode: string | null;
  unit: string;
  stockMilli: number;
  taxRateBps: number;
  reviewRequired: boolean;
  expiresAt: string | null;
  units: PosUnit[];
};

export type SaleItemInput = {
  productUnitId: string;
  qtyMilli: number;
  discountCents?: number;
};

export type SalePaymentInput = {
  method: string;
  amountCents: number;
  reference?: string | null;
};

export type CreateSaleInput = {
  items: SaleItemInput[];
  payments: SalePaymentInput[];
  docType?: string;
  notes?: string | null;
  customerName?: string | null;
  customerDoc?: string | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  customerAddress?: string | null;
};

export type SaleResult = {
  id: string;
  number: string;
  docType: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  paidCents: number;
  itemCount: number;
  createdAt: string;
};

export type SaleListRow = {
  id: string;
  number: string;
  series: string;
  docType: string;
  status: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  itemCount: number;
  methods: string | null;
  cashier: string | null;
  cashSessionId: string | null;
  createdAt: string;
};

export type SalePage = {
  items: SaleListRow[];
  total: number;
  limit: number;
  offset: number;
};

export type SaleItemRow = {
  description: string;
  presentation: string | null;
  qtyMilli: number;
  factorMilli: number;
  unitPriceCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
};

export type SalePaymentRow = {
  method: string;
  amountCents: number;
  reference: string | null;
};

export type SaleDetail = {
  id: string;
  number: string;
  series: string;
  docType: string;
  status: string;
  subtotalCents: number;
  taxCents: number;
  discountCents: number;
  totalCents: number;
  paidCents: number;
  notes: string | null;
  createdAt: string;
  cancelledAt: string | null;
  cancelReason: string | null;
  cashier: string | null;
  customerName: string | null;
  customerDoc: string | null;
  cashSessionId: string | null;
  items: SaleItemRow[];
  payments: SalePaymentRow[];
};

export type PaymentMethodTotal = {
  method: string;
  amountCents: number;
  count: number;
};

export type CashMovementRow = {
  id: string;
  movementType: string;
  amountCents: number;
  reason: string | null;
  createdAt: string;
};

export type CashSessionDetail = {
  id: string;
  status: string;
  openingCents: number;
  expectedCents: number;
  countedCents: number;
  differenceCents: number;
  openedAt: string;
  closedAt: string | null;
  notes: string | null;
  cashier: string | null;
  salesCount: number;
  salesTotalCents: number;
  cashSalesCents: number;
  cashInCents: number;
  cashOutCents: number;
  expectedLiveCents: number;
  yapeSalesCents: number;
  countedYapeCents: number;
  yapeDifferenceCents: number;
  payments: PaymentMethodTotal[];
  movements: CashMovementRow[];
};

export type CashSessionRow = {
  id: string;
  status: string;
  openingCents: number;
  expectedCents: number;
  countedCents: number;
  differenceCents: number;
  openedAt: string;
  closedAt: string | null;
  cashier: string | null;
  salesCount: number;
};

// ------------------------------------------------------------------ Autenticación

export type UserInfo = {
  id: string;
  username: string;
  fullName: string;
  roles: string[];
  permissions: string[];
  mustChangePassword: boolean;
};

export type CreateUserInput = {
  username: string;
  fullName: string;
  password: string;
  roleCode: string;
};

export type UserRow = {
  id: string;
  username: string;
  fullName: string;
  isActive: boolean;
  roles: string[];
  lastLoginAt: string | null;
  createdAt: string;
};

// ------------------------------------------------------------- Productos (CRUD)

export type ProductUnitEdit = {
  id: string;
  name: string;
  factorMilli: number;
  priceCents: number;
  costMicros: number;
  isDefault: boolean;
};

export type ProductEditDetail = {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  category: string | null;
  brand: string | null;
  taxRateBps: number;
  minStockMilli: number;
  maxStockMilli: number;
  stockMilli: number;
  isActive: boolean;
  reviewRequired: boolean;
  reviewNotes: string | null;
  expiresAt: string | null;
  barcodes: string[];
  units: ProductUnitEdit[];
};

export type SaveProductInput = {
  id?: string | null;
  sku: string;
  name: string;
  description?: string | null;
  categoryName?: string | null;
  brandName?: string | null;
  barcode?: string | null;
  expiresAt?: string | null;
  salePriceCents: number;
  costMicros: number;
  minStockMilli: number;
  maxStockMilli: number;
  taxRateBps: number;
  isActive: boolean;
  clearReview: boolean;
};

// ---------------------------------------------------------------------- Compras

export type PurchaseItemInput = {
  productUnitId: string;
  qtyMilli: number;
  unitCostMicros: number;
  expiresAt?: string | null;
  /** Si viene, actualiza el precio de venta de esta presentación al registrar la compra. */
  salePriceCents?: number | null;
};

export type CreatePurchaseInput = {
  supplierName?: string | null;
  supplierTaxId?: string | null;
  docType?: string;
  documentNumber?: string | null;
  notes?: string | null;
  items: PurchaseItemInput[];
};

export type PurchaseRow = {
  id: string;
  number: string;
  docType: string;
  documentNumber: string | null;
  supplierName: string | null;
  status: string;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  itemCount: number;
  receivedAt: string;
};

export type PurchaseItemRow = {
  description: string;
  qtyMilli: number;
  factorMilli: number;
  unitCostMicros: number;
  totalCostMicros: number;
};

export type PurchasePaymentRow = {
  id: string;
  method: string;
  amountCents: number;
  reference: string | null;
  createdAt: string;
};

export type PurchaseDetail = {
  id: string;
  number: string;
  docType: string;
  documentNumber: string | null;
  supplierName: string | null;
  status: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  notes: string | null;
  receivedAt: string;
  items: PurchaseItemRow[];
  payments: PurchasePaymentRow[];
};

// ----------------------------------------------------------------- Clientes / fiado

export type CustomerRow = {
  id: string;
  name: string;
  taxId: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  creditLimitCents: number;
  balanceCents: number;
  creditTotalCents: number;
  paymentsTotalCents: number;
  createdAt: string;
};

export type CreateCustomerInput = {
  name: string;
  taxId?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  creditLimitCents: number;
};

export type SupplierRow = {
  id: string;
  name: string;
  taxId: string | null;
  phone: string | null;
  purchasesCount: number;
  balanceCents: number;
};

export type CreditPaymentRow = {
  id: string;
  method: string;
  amountCents: number;
  notes: string | null;
  createdAt: string;
};

// ----------------------------------------------------------------------- Reportes

export type DaySalesRow = { date: string; count: number; totalCents: number };
export type TopProductRow = { name: string; sku: string; qtyMilli: number; revenueCents: number; marginCents: number };
export type LowStockRow = { productId: string; name: string; sku: string; unit: string; stockMilli: number; minStockMilli: number };
export type KardexRow = {
  id: string;
  createdAt: string;
  movementType: string;
  productName: string;
  qtyMilli: number;
  unitCostMicros: number;
  referenceType: string | null;
  referenceId: string | null;
  notes: string | null;
};
export type ReportsData = {
  days: number;
  salesTotalCents: number;
  salesCount: number;
  avgTicketCents: number;
  taxCents: number;
  marginCents: number;
  purchasesTotalCents: number;
  inventoryValueCents: number;
  receivablesCents: number;
  payablesCents: number;
  salesByDay: DaySalesRow[];
  byPayment: PaymentMethodTotal[];
  topProducts: TopProductRow[];
  lowStock: LowStockRow[];
  byCashier: CashierSalesRow[];
  byHour: HourSalesRow[];
  deadStock: DeadStockRow[];
  expiring: ExpiryRow[];
};

// ---------------------------------------------------------------- Configuración

export type SettingEntry = { key: string; value: string };
export type SunatDocRow = {
  id: string;
  saleId: string;
  docType: string;
  series: string;
  number: string;
  status: string;
  providerMessage: string | null;
  attempts: number;
  creditNoteStatus: string | null;
  creditNoteAttempts: number;
  createdAt: string;
  updatedAt: string;
};
export type BackupRow = { fileName: string; sizeBytes: number; createdAt: string };
// ---------------------------------------------------------------------- Inventario

export type InventorySummary = {
  products: number;
  withStock: number;
  outOfStock: number;
  lowStock: number;
  negativeStock: number;
  inventoryValueCents: number;
  todayMovements: number;
  todayPurchasesMilli: number;
  todaySalesMilli: number;
  todayAdjustmentsMilli: number;
  todaySnapshotGenerated: boolean;
  expiredProducts: number;
  expiringProducts: number;
};

export type InventoryRow = {
  productId: string;
  sku: string;
  name: string;
  category: string | null;
  brand: string | null;
  unit: string;
  stockMilli: number;
  minStockMilli: number;
  costMicros: number;
  priceCents: number;
  valueCents: number;
  lastMovementAt: string | null;
};

export type InventoryPage = { items: InventoryRow[]; total: number; limit: number; offset: number };

export type DailyInventoryRow = {
  id: string;
  date: string;
  generatedBy: string | null;
  productsCount: number;
  openingValueCents: number;
  closingValueCents: number;
  purchasesMilli: number;
  salesMilli: number;
  generatedAt: string;
};

export type DailyInventoryItemRow = {
  sku: string;
  name: string;
  unit: string;
  openingMilli: number;
  purchasesMilli: number;
  salesMilli: number;
  cancellationsMilli: number;
  adjustmentsMilli: number;
  initialMilli: number;
  closingMilli: number;
  unitCostMicros: number;
  valueCents: number;
};

export type DailyCloseResult = {
  generatedDate: string | null;
  snapshotExists: boolean;
  backupCreated: boolean;
  backupFile: string | null;
};
export type DailyCountPlanProduct = {
  productId: string;
  name: string;
  sku: string;
  category: string | null;
  unit: string;
  stockMilli: number;
  minStockMilli: number;
  assignedCashierId: string | null;
  assignedCashierName: string | null;
};

export type DailyCountCashier = {
  id: string;
  name: string;
};

export type DailyCountResult = {
  productId: string;
  name: string;
  stockMilli: number;
};

export type DailyCountPlanCategory = {
  label: string;
  productCount: number;
  /** Días del ciclo (1–30) en los que se cuenta esta categoría. */
  assignedDays: number[];
  /** Productos de esta categoría asignados a la fecha consultada. */
  todayCount: number;
};

export type DailyCountPlanDay = {
  day: number;
  date: string;
  productCount: number;
  categories: string[];
  /** Reparto de ese día entre cajeros (quién cuenta qué cantidad). */
  assignments: Array<{
    cashierId: string | null;
    cashierName: string | null;
    productCount: number;
  }>;
};

export type DailyCountPlan = {
  date: string;
  /** Día del ciclo actual para la fecha consultada (1–30). */
  cycleDay: number;
  cycleLength: number;
  cycleStartDate: string;
  totalProducts: number;
  perDayTarget: number;
  cashiers: DailyCountCashier[];
  todaysProducts: DailyCountPlanProduct[];
  categories: DailyCountPlanCategory[];
  days: DailyCountPlanDay[];
};

export type DailyInventoryPage = {
  snapshot: DailyInventoryRow;
  items: DailyInventoryItemRow[];
  total: number;
  limit: number;
  offset: number;
};
// ------------------------------------------------------------- Borradores del POS

export type PosDraftItemInput = { productUnitId: string; qtyMilli: number; discountCents?: number };

export type PosDraftInput = {
  id?: string | null;
  label?: string | null;
  docType?: string;
  customerName?: string | null;
  customerDoc?: string | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  customerAddress?: string | null;
  payments: SalePaymentInput[];
  items: PosDraftItemInput[];
};

export type PosDraftRow = {
  id: string;
  label: string;
  docType: string;
  customerName: string | null;
  totalCents: number;
  itemCount: number;
  cashier: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PosDraftItemRow = {
  productId: string;
  productUnitId: string;
  sku: string;
  description: string;
  presentation: string | null;
  factorMilli: number;
  priceCents: number;
  taxRateBps: number;
  qtyMilli: number;
  discountCents: number;
};

export type PosDraftDetail = {
  id: string;
  label: string;
  docType: string;
  customerName: string | null;
  customerDoc: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  customerAddress: string | null;
  totalCents: number;
  createdAt: string;
  updatedAt: string;
  payments: SalePaymentRow[];
  items: PosDraftItemRow[];
};
export type CashierSalesRow = { userId: string; name: string; count: number; totalCents: number };
export type HourSalesRow = { hour: number; count: number; totalCents: number };
export type DeadStockRow = { productId: string; name: string; sku: string; stockMilli: number; valueCents: number; lastMovementAt: string | null };
export type ExpiryRow = { productId: string; name: string; sku: string; unit: string; stockMilli: number; expiresAt: string; daysLeft: number };
export type AuditLogRow = { id: string; createdAt: string; userName: string | null; action: string; entity: string; entityId: string | null; afterJson: string | null };
export type SunatRetrySummary = { attempted: number; accepted: number; failed: number };