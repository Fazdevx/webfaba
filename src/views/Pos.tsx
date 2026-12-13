import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";

const BarcodeScanner = lazy(() => import("../components/BarcodeScanner"));
import {
  AlertTriangle,
  Banknote,
  Camera,
  CheckCircle2,
  CreditCard,
  FileText,
  FolderOpen,
  HandCoins,
  Minus,
  Monitor,
  PackageSearch,
  Plus,
  Printer,
  ReceiptText,
  Save,
  ScanBarcode,
  Smartphone,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import {
  createSale,
  deletePosDraft,
  findPosProductByBarcode,
  getOpenCashSession,
  getPosDraft,
  getSaleDetail,
  getSettings,
  getYapeQr,
  listCustomers,
  listPosDrafts,
  openCashSession,
  savePosDraft,
  saveProduct,
  searchPosProducts,
} from "../api";
import { TicketPrint } from "../components/TicketPrint";
import { clearCustomerDisplay, publishCustomerDisplay } from "../customerDisplayStore";
import {
  centsToInput,
  formatDate,
  formatMoney,
  formatQty,
  parseCostToMicros,
  parseMoneyToCents,
} from "../format";
import type { CashSessionDetail, CustomerRow, PageKey, PosDraftRow, PosProduct, PosUnit, SaleDetail, SaleResult, UserInfo } from "../types";

/** Ventana de cliente ya abierta (se conserva entre navegaciones del POS). */
let customerWindowRef: Window | null = null;

type PosProps = {
  onNavigate: (page: PageKey) => void;
  user: UserInfo;
};

type CartLine = {
  unitId: string;
  productId: string;
  productName: string;
  unitName: string;
  factorMilli: number;
  priceCents: number;
  taxRateBps: number;
  qtyMilli: number;
  stepMilli: number;
  discountCents: number;
  expiresAt: string | null;
  alternatives: PosUnit[];
};

function expiryBadge(expiresAt: string | null): { text: string; className: string } | null {
  if (!expiresAt) return null;
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  if (expiresAt < todayStr) {
    return { text: `VENCIDO ${expiresAt}`, className: "pos-expiry-pill expired" };
  }
  const days = Math.round(
    (Date.UTC(...(expiresAt.split("-").map(Number) as [number, number, number])) -
      Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) /
      86_400_000,
  );
  if (days <= 30) {
    return { text: `Vence ${expiresAt}`, className: "pos-expiry-pill soon" };
  }
  return null;
}

type PaymentLine = {
  id: string;
  method: string;
  amount: string;
};

type ReceiptState = {
  sale: SaleResult;
  changeCents: number;
  detail: SaleDetail | null;
};

const PAYMENT_METHODS = [
  { code: "EFECTIVO", label: "Efectivo", icon: Banknote },
  { code: "YAPE", label: "Yape", icon: Smartphone },
  { code: "PLIN", label: "Plin", icon: Smartphone },
  { code: "TARJETA", label: "Tarjeta", icon: CreditCard },
  { code: "TRANSFERENCIA", label: "Transferencia", icon: CreditCard },
  { code: "FIADO", label: "Fiado", icon: HandCoins },
] as const;

let paymentSequence = 1;

function newPaymentLine(method: string, amount = ""): PaymentLine {
  paymentSequence += 1;
  return { id: `pay-${paymentSequence}`, method, amount };
}

function methodIcon(method: string) {
  return PAYMENT_METHODS.find((item) => item.code === method)?.icon ?? Banknote;
}

export function Pos({ onNavigate, user }: PosProps) {
  const canCreateProduct = user.permissions.includes("inventory.manage");
  const canSeeStock =
    user.permissions.includes("inventory.manage") || user.permissions.includes("reports.view");
  const [session, setSession] = useState<CashSessionDetail | null>(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [openingInput, setOpeningInput] = useState("0.00");
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PosProduct[]>([]);
  const [searching, setSearching] = useState(false);
  const [scanning, setScanning] = useState(false);

  const [cart, setCart] = useState<CartLine[]>([]);
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  const [docType, setDocType] = useState<"TICKET" | "BOLETA" | "FACTURA">("TICKET");
  const [payments, setPayments] = useState<PaymentLine[]>([
    newPaymentLine("EFECTIVO"),
  ]);
  const [cashReceived, setCashReceived] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerDoc, setCustomerDoc] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [customerAddress, setCustomerAddress] = useState("");
  const [savedCustomers, setSavedCustomers] = useState<CustomerRow[]>([]);
  const [drafts, setDrafts] = useState<PosDraftRow[]>([]);
  const [showDrafts, setShowDrafts] = useState(false);
  const [draftLabel, setDraftLabel] = useState("");
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [currentDraftId, setCurrentDraftId] = useState<string | null>(null);
  const [yapeQr, setYapeQr] = useState<string | null>(null);
  const [showQuote, setShowQuote] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  const [quoteCustomer, setQuoteCustomer] = useState("");
  const [quoteNumber, setQuoteNumber] = useState("");

  const [showCreateProduct, setShowCreateProduct] = useState(false);
  const [createCode, setCreateCode] = useState("");
  const [createSku, setCreateSku] = useState("");
  const [createName, setCreateName] = useState("");
  const [createPrice, setCreatePrice] = useState("");
  const [createCost, setCreateCost] = useState("");
  const [createMinStock, setCreateMinStock] = useState("0");
  const [createCategory, setCreateCategory] = useState("");
  const [createBrand, setCreateBrand] = useState("");
  const [createTaxRate, setCreateTaxRate] = useState("1800");

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<ReceiptState | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const loadSession = useCallback(() => {
    setSessionLoading(true);
    getOpenCashSession()
      .then((current) => setSession(current))
      .catch((reason: unknown) =>
        setSessionError(reason instanceof Error ? reason.message : String(reason)),
      )
      .finally(() => setSessionLoading(false));
  }, []);

  useEffect(() => {
    loadSession();
  }, [loadSession]);

  // Atajos de teclado del POS:
  // F2 cobrar · F4 buscar/escanear · F6 borradores · F7 guardar borrador ·
  // F9 pantalla del cliente · ↑/↓ elegir línea · +/− cantidad · Esc cerrar ventanas.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setShowCreateProduct(false);
        setShowDrafts(false);
        return;
      }
      if (showCreateProduct || showDrafts || receipt) return;

      if (event.key === "F2") {
        event.preventDefault();
        if (canCharge && !busy) void handleCharge();
        return;
      }
      if (event.key === "F4") {
        event.preventDefault();
        focusScanner();
        return;
      }
      if (event.key === "F9") {
        event.preventDefault();
        void openCustomerDisplay();
        return;
      }
      if (event.key === "F7") {
        event.preventDefault();
        if (cart.length > 0 && !busy) void handleSaveDraft();
        return;
      }
      if (event.key === "F6") {
        event.preventDefault();
        refreshDrafts();
        setShowDrafts(true);
        return;
      }

      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName);
      const isScanInput = Boolean(target && searchRef.current && target === searchRef.current);
      const isArrow = event.key === "ArrowUp" || event.key === "ArrowDown";
      // Las flechas también funcionan con el foco en el escáner/buscador
      // (es donde vive el cursor en el POS); en cantidad/descuento no.
      if ((typing && !isScanInput) || cart.length === 0) return;
      if (typing && isScanInput && !isArrow) return;

      if (isArrow) {
        event.preventDefault();
        const index = cart.findIndex((line) => line.unitId === selectedLineId);
        const nextIndex =
          event.key === "ArrowDown"
            ? Math.min(cart.length - 1, (index < 0 ? -1 : index) + 1)
            : Math.max(0, index <= 0 ? 0 : index - 1);
        setSelectedLineId(cart[nextIndex]?.unitId ?? null);
        return;
      }
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        const line = cart.find((l) => l.unitId === selectedLineId) ?? cart[cart.length - 1];
        if (line) bumpQuantity(line.unitId, line.stepMilli);
        return;
      }
      if (event.key === "-" || event.key === "_") {
        event.preventDefault();
        const line = cart.find((l) => l.unitId === selectedLineId) ?? cart[cart.length - 1];
        if (line) bumpQuantity(line.unitId, -line.stepMilli);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // El contenedor del carrito se desplaza siguiendo la línea elegida
  // con ↑/↓ (o al agregar), para que el producto nunca quede fuera de vista.
  useEffect(() => {
    if (!selectedLineId) return;
    document
      .querySelector(`[data-cart-line="${selectedLineId}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selectedLineId]);

  useEffect(() => {
    listCustomers()
      .then(setSavedCustomers)
      .catch(() => undefined);
    listPosDrafts()
      .then(setDrafts)
      .catch(() => undefined);
    getYapeQr()
      .then(setYapeQr)
      .catch(() => undefined);
  }, []);

  const hasYape = payments.some((payment) => payment.method === "YAPE");

  function refreshDrafts() {
    listPosDrafts()
      .then(setDrafts)
      .catch(() => undefined);
  }

  function buildPaymentInputs() {
    if (payments.length === 1) {
      return [{ method: payments[0].method, amountCents: totals.total }];
    }
    return payments
      .map((payment) => ({
        method: payment.method,
        amountCents: parseMoneyToCents(payment.amount),
      }))
      .filter((payment) => payment.amountCents > 0);
  }

  function applySavedCustomer(match: CustomerRow) {
    setCustomerName(match.name);
    setCustomerDoc(match.taxId ?? "");
    setCustomerPhone(match.phone ?? "");
    setCustomerEmail(match.email ?? "");
    setCustomerAddress(match.address ?? "");
  }

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearching(true);
      searchPosProducts(query.trim(), 24)
        .then((items) => {
          if (!cancelled) setResults(items);
        })
        .catch((reason: unknown) => {
          if (!cancelled) {
            setError(reason instanceof Error ? reason.message : String(reason));
          }
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const totals = useMemo(() => {
    let total = 0;
    let tax = 0;
    for (const line of cart) {
      const gross = Math.round((line.priceCents * line.qtyMilli) / 1000);
      const net = Math.max(0, gross - (line.discountCents ?? 0));
      const lineTax =
        line.taxRateBps > 0
          ? Math.round((net * line.taxRateBps) / (10_000 + line.taxRateBps))
          : 0;
      total += net;
      tax += Math.min(lineTax, net);
    }
    return { total, tax, subtotal: total - tax };
  }, [cart]);

  const hasFiado = payments.some((payment) => payment.method === "FIADO");

  useEffect(() => {
    publishCustomerDisplay({
      lines: cart.map((line) => ({
        name: line.factorMilli > 1000 ? `${line.productName} (${line.unitName})` : line.productName,
        qtyMilli: line.qtyMilli,
        priceCents: line.priceCents,
      })),
      totalCents: totals.total,
      subtotalCents: totals.subtotal,
      taxCents: totals.tax,
    });
  }, [cart, totals]);

  // Al salir del POS, la pantalla del cliente vuelve a «esperando productos»
  // en vez de quedarse congelada con el último carrito.
  useEffect(() => {
    return () => clearCustomerDisplay();
  }, []);

  const singleCash = payments.length === 1 && payments[0].method === "EFECTIVO";
  const cashReceivedCents = singleCash
    ? cashReceived.trim()
      ? parseMoneyToCents(cashReceived)
      : totals.total
    : 0;
  const multiPaymentsTotal = payments.reduce(
    (sum, payment) => sum + parseMoneyToCents(payment.amount),
    0,
  );
  const appliedTotal = payments.length === 1 ? totals.total : multiPaymentsTotal;
  const remainingCents = totals.total - appliedTotal;
  const changeCents = singleCash
    ? Math.max(0, cashReceivedCents - totals.total)
    : 0;

  const canCharge =
    Boolean(session) &&
    cart.length > 0 &&
    totals.total > 0 &&
    !busy &&
    (payments.length === 1
      ? !singleCash || cashReceivedCents >= totals.total
      : remainingCents === 0);

  function focusScanner() {
    window.setTimeout(() => searchRef.current?.focus(), 40);
  }

  function addUnit(product: PosProduct, unit: PosUnit, quantity = 1000) {
    setSelectedLineId(unit.id);
    const stepMilli =
      product.unit === "KG" || product.unit === "LT" ? 250 : 1000;
    setCart((current) => {
      const existing = current.find((line) => line.unitId === unit.id);
      if (existing) {
        return current.map((line) =>
          line.unitId === unit.id
            ? { ...line, qtyMilli: line.qtyMilli + quantity }
            : line,
        );
      }
      return [
        ...current,
        {
          unitId: unit.id,
          productId: product.id,
          productName: product.name,
          unitName: unit.name,
          factorMilli: unit.factorMilli,
          priceCents: unit.priceCents,
          taxRateBps: product.taxRateBps,
          qtyMilli: quantity,
          stepMilli,
          discountCents: 0,
          expiresAt: product.expiresAt,
          alternatives: product.units,
        },
      ];
    });
    setError(null);
    setQuery("");
    focusScanner();
  }

  function openCreateProduct(code: string) {
    if (!canCreateProduct) return;
    setCreateCode(code);
    setCreateSku(code);
    setCreateName("");
    setCreatePrice("");
    setCreateCost("");
    setCreateMinStock("0");
    setCreateCategory("");
    setCreateBrand("");
    setCreateTaxRate("1800");
    setError(null);
    setShowCreateProduct(true);
  }

  async function handleCreateProduct() {
    if (!createName.trim() || !createSku.trim()) {
      setError("El nombre y el SKU son obligatorios para crear el producto.");
      return;
    }
    const priceCents = parseMoneyToCents(createPrice);
    if (priceCents <= 0) {
      setError("Ingresa el precio de venta del producto.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await saveProduct({
        id: null,
        sku: createSku.trim(),
        name: createName.trim(),
        description: null,
        categoryName: createCategory.trim() || null,
        brandName: createBrand.trim() || null,
        barcode: createCode.trim() || null,
        salePriceCents: priceCents,
        costMicros: parseCostToMicros(createCost),
        minStockMilli: Math.round((Number(createMinStock.replace(",", ".")) || 0) * 1000),
        maxStockMilli: 0,
        taxRateBps: Number(createTaxRate) || 0,
        isActive: true,
        clearReview: false,
      });
      setShowCreateProduct(false);
      setQuery("");
      const found = (await searchPosProducts(saved.sku, 5).catch(() => [] as PosProduct[])).find(
        (p) => p.id === saved.id,
      );
      const unit = found?.units.find((u) => u.isDefault) ?? found?.units[0];
      if (found && unit) {
        addUnit(found, unit);
      } else {
        const base = saved.units.find((u) => u.isDefault) ?? saved.units[0];
        if (base) {
          setCart((current) => [
            ...current,
            {
              unitId: base.id,
              productId: saved.id,
              productName: saved.name,
              unitName: base.name,
              factorMilli: base.factorMilli,
              priceCents: base.priceCents,
              taxRateBps: saved.taxRateBps,
              qtyMilli: 1000,
              stepMilli: 1000,
              discountCents: 0,
              expiresAt: saved.expiresAt,
              alternatives: saved.units.map((u) => ({
                id: u.id,
                name: u.name,
                factorMilli: u.factorMilli,
                priceCents: u.priceCents,
                costMicros: u.costMicros,
                isDefault: u.isDefault,
              })),
            },
          ]);
        }
      }
      setDraftNotice(`Producto «${saved.name}» creado y agregado a la venta.`);
      focusScanner();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleScan() {
    await scanCode(query.trim());
  }

  async function scanCode(rawCode: string): Promise<boolean> {
    const code = rawCode.trim();
    if (!code || scanning) return false;
    setScanning(true);
    setError(null);
    try {
      const product = await findPosProductByBarcode(code);
      if (!product) {
        // Enter también sirve para agregar por nombre/SKU exacto si existe
        // (no abrir el alta cuando el producto ya está en el catálogo).
        const matches = await searchPosProducts(code, 8).catch(() => [] as PosProduct[]);
        const exact = matches.find(
          (item) =>
            item.name.toLowerCase() === code.toLowerCase() ||
            item.sku.toLowerCase() === code.toLowerCase(),
        );
        if (exact) {
          const unit = exact.units.find((item) => item.isDefault) ?? exact.units[0];
          if (unit) {
            addUnit(exact, unit);
            return true;
          }
        }
        setQuery(code);
        if (canCreateProduct) {
          openCreateProduct(code);
        } else {
          setError(
            `No encontramos el código «${code}». Revisa la búsqueda o pídele a un administrador que lo cree.`,
          );
        }
        return false;
      }
      const unit = product.units.find((item) => item.isDefault) ?? product.units[0];
      if (!unit) {
        setError("El producto no tiene una presentación configurada.");
        return false;
      }
      addUnit(product, unit);
      return true;
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setScanning(false);
    }
  }

  function setQuantity(unitId: string, value: string) {
    const parsed = Number(value.replace(",", "."));
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const qtyMilli = Math.max(1, Math.round(parsed * 1000));
    setCart((current) =>
      current.map((line) =>
        line.unitId === unitId ? { ...line, qtyMilli } : line,
      ),
    );
  }

  function bumpQuantity(unitId: string, delta: number) {
    setCart((current) =>
      current.map((line) =>
        line.unitId === unitId
          ? { ...line, qtyMilli: Math.max(1, line.qtyMilli + delta) }
          : line,
      ),
    );
  }

  function removeLine(unitId: string) {
    setCart((current) => current.filter((line) => line.unitId !== unitId));
    if (selectedLineId === unitId) {
      setSelectedLineId(null);
    }
  }

  function switchPresentation(current: CartLine, target: PosUnit) {
    if (target.id === current.unitId) return;
    // La cantidad se CONVIERTE, no se copia: 5 unidades → 1 paquete x5.
    // Así el total (y las unidades base descontadas) no se multiplica.
    const convertedQty = Math.max(
      1,
      Math.round((current.qtyMilli * current.factorMilli) / target.factorMilli),
    );
    setCart((prev) => {
      const hasTargetLine = prev.some((line) => line.unitId === target.id);
      if (hasTargetLine) {
        // Ya hay una línea con esa presentación: se suma la cantidad convertida.
        return prev
          .map((line) =>
            line.unitId === target.id
              ? { ...line, qtyMilli: line.qtyMilli + convertedQty }
              : line,
          )
          .filter((line) => line.unitId !== current.unitId);
      }
      return prev.map((line) =>
        line.unitId === current.unitId
          ? {
              ...line,
              unitId: target.id,
              unitName: target.name,
              factorMilli: target.factorMilli,
              priceCents: target.priceCents,
              qtyMilli: convertedQty,
            }
          : line,
      );
    });
    setSelectedLineId(target.id);
    setError(null);
  }

  function setLineDiscount(unitId: string, value: string) {
    const discountCents = parseMoneyToCents(value);
    setCart((current) =>
      current.map((line) => (line.unitId === unitId ? { ...line, discountCents } : line)),
    );
  }

  async function openCustomerDisplay() {
    // En web: pestaña/ventana nueva con la pantalla del cliente.
    if (customerWindowRef && !customerWindowRef.closed) {
      customerWindowRef.focus();
      return;
    }
    customerWindowRef = window.open(
      `${window.location.pathname}?customer=1`,
      "fabamarket-customer-display",
      "width=920,height=720",
    );
  }

  function resetCheckout() {
    setPayments([newPaymentLine("EFECTIVO")]);
    setCashReceived("");
    setCustomerName("");
    setCustomerDoc("");
    setCustomerPhone("");
    setCustomerEmail("");
    setCustomerAddress("");
    setDocType("TICKET");
    setCurrentDraftId(null);
    setDraftNotice(null);
  }

  async function handleOpenCash() {
    setOpening(true);
    setSessionError(null);
    try {
      const current = await openCashSession(parseMoneyToCents(openingInput));
      setSession(current);
    } catch (reason: unknown) {
      setSessionError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setOpening(false);
    }
  }

  function updatePayment(id: string, patch: Partial<PaymentLine>) {
    setPayments((current) =>
      current.map((payment) =>
        payment.id === id ? { ...payment, ...patch } : payment,
      ),
    );
  }

  function addPaymentLine() {
    setPayments((current) => {
      if (current.length === 1) {
        const filled = {
          ...current[0],
          amount: centsToInput(totals.total),
        };
        return [filled, newPaymentLine("YAPE")];
      }
      return [...current, newPaymentLine("TARJETA")];
    });
  }

  function removePaymentLine(id: string) {
    setPayments((current) =>
      current.length > 1
        ? current.filter((payment) => payment.id !== id)
        : current,
    );
  }

  function fillRemaining(id: string) {
    setPayments((current) => {
      const others = current
        .filter((payment) => payment.id !== id)
        .reduce((sum, payment) => sum + parseMoneyToCents(payment.amount), 0);
      const target = Math.max(0, totals.total - others);
      return current.map((payment) =>
        payment.id === id ? { ...payment, amount: centsToInput(target) } : payment,
      );
    });
  }

  function openQuote() {
    if (cart.length === 0) {
      setError("Agrega al menos un producto para cotizar.");
      return;
    }
    const stamp = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const datePart = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}`;
    const randomPart = String(Math.floor(1000 + Math.random() * 9000));
    setQuoteNumber(`COT-${datePart}-${randomPart}`);
    setQuoteCustomer(customerName);
    setError(null);
    setShowQuote(true);
  }

  async function handleSaveQuote() {
    setBusy(true);
    setError(null);
    try {
      const saved = await savePosDraft({
        id: null,
        label: `Cotización ${quoteNumber}`,
        docType: "COTIZACION",
        customerName: quoteCustomer.trim() || null,
        customerDoc: customerDoc.trim() || null,
        customerPhone: customerPhone.trim() || null,
        customerEmail: customerEmail.trim() || null,
        customerAddress: customerAddress.trim() || null,
        payments: [],
        items: cart.map((line) => ({
          productUnitId: line.unitId,
          qtyMilli: line.qtyMilli,
          discountCents: line.discountCents ?? 0,
        })),
      });
      setShowQuote(false);
      setCart([]);
      resetCheckout();
      setQuoteCustomer("");
      setDraftNotice(
        `Cotización guardada: «${saved.label}» · ${formatMoney(saved.totalCents)} (en Borradores).`,
      );
      clearCustomerDisplay();
      refreshDrafts();
      focusScanner();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveDraft() {
    if (cart.length === 0) {
      setError("Agrega al menos un producto antes de guardar el borrador.");
      return;
    }
    setBusy(true);
    setError(null);
    setDraftNotice(null);
    try {
      const saved = await savePosDraft({
        id: currentDraftId,
        label: draftLabel.trim() || null,
        docType,
        customerName: customerName.trim() || null,
        customerDoc: customerDoc.trim() || null,
        customerPhone: customerPhone.trim() || null,
        customerEmail: customerEmail.trim() || null,
        customerAddress: customerAddress.trim() || null,
        payments: buildPaymentInputs(),
        items: cart.map((line) => ({
          productUnitId: line.unitId,
          qtyMilli: line.qtyMilli,
          discountCents: line.discountCents ?? 0,
        })),
      });
      // Guardar el borrador deja el carrito vacío para la siguiente venta
      // (el borrador queda en Borradores para retomarlo cuando se necesite).
      setCart([]);
      resetCheckout();
      setDraftLabel("");
      setDraftNotice(
        `Borrador guardado: «${saved.label}» · ${formatMoney(saved.totalCents)}. Carrito listo para una nueva venta.`,
      );
      clearCustomerDisplay();
      refreshDrafts();
      focusScanner();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleLoadDraft(draftId: string) {
    if (cart.length > 0 && !window.confirm("Ya hay productos en el carrito. ¿Cargar el borrador y reemplazarlos?")) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const detail = await getPosDraft(draftId);
      const lines: CartLine[] = await Promise.all(
        detail.items.map(async (item) => {
          let productName = item.description;
          let unitName = item.presentation ?? "UNIDAD";
          let factorMilli = item.factorMilli;
          let priceCents = item.priceCents;
          let taxRateBps = item.taxRateBps;
          let stepMilli = 1000;
          let expiresAt: string | null = null;
          let alternatives: PosUnit[] = [
            {
              id: item.productUnitId,
              name: unitName,
              factorMilli: item.factorMilli,
              priceCents: item.priceCents,
              costMicros: 0,
              isDefault: true,
            },
          ];
          try {
            const found = (await searchPosProducts(item.sku, 5)).find((p) => p.id === item.productId);
            const unit = found?.units.find((u) => u.id === item.productUnitId);
            if (found && unit) {
              productName = found.name;
              unitName = unit.name;
              factorMilli = unit.factorMilli;
              priceCents = unit.priceCents;
              taxRateBps = found.taxRateBps;
              stepMilli = found.unit === "KG" || found.unit === "LT" ? 250 : 1000;
              expiresAt = found.expiresAt;
              alternatives = found.units;
            }
          } catch {
            // Se usa la foto guardada en el borrador.
          }
          return {
            unitId: item.productUnitId,
            productId: item.productId,
            productName,
            unitName,
            factorMilli,
            priceCents,
            taxRateBps,
            qtyMilli: item.qtyMilli,
            stepMilli,
            discountCents: item.discountCents,
            expiresAt,
            alternatives,
          };
        }),
      );
      setCart(lines);
      setSelectedLineId(lines[0]?.unitId ?? null);
      setDocType(detail.docType === "BOLETA" || detail.docType === "FACTURA" ? detail.docType : "TICKET");
      setCustomerName(detail.customerName ?? "");
      setCustomerDoc(detail.customerDoc ?? "");
      setCustomerPhone(detail.customerPhone ?? "");
      setCustomerEmail(detail.customerEmail ?? "");
      setCustomerAddress(detail.customerAddress ?? "");
      if (detail.payments.length === 0) {
        setPayments([newPaymentLine("EFECTIVO")]);
      } else if (detail.payments.length === 1) {
        setPayments([newPaymentLine(detail.payments[0].method)]);
      } else {
        setPayments(
          detail.payments.map((payment) => ({
            ...newPaymentLine(payment.method),
            amount: centsToInput(payment.amountCents),
          })),
        );
      }
      setCurrentDraftId(detail.id);
      setShowDrafts(false);
      setDraftNotice(`Borrador «${detail.label}» cargado.`);
      focusScanner();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteDraft(draftId: string) {
    setBusy(true);
    setError(null);
    try {
      await deletePosDraft(draftId);
      if (currentDraftId === draftId) setCurrentDraftId(null);
      refreshDrafts();
      setDraftNotice("Borrador eliminado.");
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleCharge() {
    setError(null);
    if (!session) {
      setError("Abre la caja antes de cobrar.");
      return;
    }
    if (cart.length === 0) {
      setError("Agrega al menos un producto al carrito.");
      return;
    }
    if (hasFiado && !customerName.trim()) {
      setError("Para vender al fiado indica el nombre del cliente.");
      return;
    }
    if (docType === "FACTURA" && customerDoc.trim().length !== 11) {
      setError("Para emitir una factura se requiere el RUC (11 dígitos) del cliente.");
      return;
    }
    if (!canCharge) {
      if (singleCash && cashReceivedCents < totals.total) {
        setError("El efectivo recibido es menor que el total.");
      } else if (remainingCents !== 0) {
        setError(
          remainingCents > 0
            ? `Falta cobrar ${formatMoney(remainingCents)}.`
            : `Los pagos exceden el total en ${formatMoney(-remainingCents)}.`,
        );
      }
      return;
    }

    const paymentInputs = buildPaymentInputs();

    setBusy(true);
    try {
      const sale = await createSale({
        items: cart.map((line) => ({
          productUnitId: line.unitId,
          qtyMilli: line.qtyMilli,
          discountCents: line.discountCents ?? 0,
        })),
        payments: paymentInputs,
        docType,
        customerName: customerName.trim() || null,
        customerDoc: customerDoc.trim() || null,
        customerPhone: customerPhone.trim() || null,
        customerEmail: customerEmail.trim() || null,
        customerAddress: customerAddress.trim() || null,
      });
      if (currentDraftId) {
        await deletePosDraft(currentDraftId).catch(() => undefined);
        refreshDrafts();
      }
      const detail = await getSaleDetail(sale.id).catch(() => null);
      setReceipt({ sale, changeCents, detail });
      setCart([]);
      resetCheckout();
      listCustomers().then(setSavedCustomers).catch(() => undefined);
      loadSession();
      focusScanner();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pos-page">
      <section className="pos-catalog card">
        <div className="pos-scan">
          <ScanBarcode size={22} />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void handleScan();
              }
            }}
            placeholder="Escanea un código de barras o busca por nombre…"
            aria-label="Escanear o buscar producto"
          />
          <span className="pos-scan-hint">
            {scanning ? "Buscando…" : "Enter para agregar"}
          </span>
          <button
            type="button"
            className="icon-button"
            onClick={() => setShowScanner(true)}
            title="Escanear código de barras con la cámara"
            aria-label="Escanear con la cámara"
          >
            <Camera size={18} />
          </button>
        </div>
        <p className="pos-shortcuts-hint">
          Atajos: <strong>F2</strong> cobrar · <strong>F4</strong> buscar · <strong>F6</strong> borradores ·{" "}
          <strong>F7</strong> guardar borrador · <strong>F9</strong> pantalla cliente · <strong>↑↓</strong> elegir
          línea · <strong>+/−</strong> cantidad
        </p>

        {!sessionLoading && !session ? (
          <div className="pos-session-banner">
            <div className="pos-session-copy">
              <Wallet size={20} />
              <div>
                <strong>La caja está cerrada</strong>
                <p>Abre una caja con el efectivo inicial para empezar a vender.</p>
              </div>
            </div>
            <div className="pos-session-form">
              <label className="field inline">
                <span>Efectivo inicial</span>
                <div className="money-input">
                  <span>S/</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={openingInput}
                    onChange={(event) => setOpeningInput(event.target.value)}
                  />
                </div>
              </label>
              <button
                type="button"
                className="primary-button"
                disabled={opening}
                onClick={() => void handleOpenCash()}
              >
                <Wallet size={16} />
                {opening ? "Abriendo…" : "Abrir caja"}
              </button>
            </div>
          </div>
        ) : null}

        {session ? (
          <div className="pos-session-banner open">
            <div className="pos-session-copy">
              <CheckCircle2 size={19} />
              <div>
                <strong>Caja abierta</strong>
                <p>
                  Desde {formatDate(session.openedAt)} · Efectivo esperado{" "}
                  {formatMoney(session.expectedLiveCents)}
                </p>
              </div>
            </div>
            <button
              type="button"
              className="ghost-button"
              onClick={() => onNavigate("cash")}
            >
              <Wallet size={16} />
              Ir a caja
            </button>
          </div>
        ) : null}

        {sessionError ? (
          <div className="inline-alert">
            <AlertTriangle size={16} />
            <span>{sessionError}</span>
          </div>
        ) : null}

        <div className="pos-results-header">
          <h2>{query.trim() ? "Resultados" : "Catálogo rápido"}</h2>
          <span>{searching ? "Buscando…" : `${results.length} productos`}</span>
        </div>

        <div className="pos-results">
          {results.map((product) => (
            <PosProductRow
              key={product.id}
              product={product}
              showStock={canSeeStock}
              onAdd={(unit) => addUnit(product, unit)}
            />
          ))}
          {!searching && results.length === 0 ? (
            <div className="empty-state compact">
              <PackageSearch size={30} />
              <strong>Sin coincidencias</strong>
              <p>
                {query.trim()
                  ? "Prueba con otro nombre, SKU o código de barras."
                  : "Importa el catálogo para empezar a vender."}
              </p>
              {query.trim() && canCreateProduct ? (
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => openCreateProduct(query.trim())}
                >
                  <Plus size={16} />
                  Crear producto «{query.trim()}»
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      <aside className="pos-checkout card">
        <div className="pos-cart-header">
          <div>
            <h2>Venta actual</h2>
            <span>{cart.length} líneas</span>
          </div>
          <div className="doc-toggle" role="group" aria-label="Comprobante">
            <button
              type="button"
              className={docType === "TICKET" ? "active" : ""}
              onClick={() => setDocType("TICKET")}
            >
              Ticket
            </button>
            <button
              type="button"
              className={docType === "BOLETA" ? "active" : ""}
              onClick={() => setDocType("BOLETA")}
            >
              Boleta
            </button>
            <button
              type="button"
              className={docType === "FACTURA" ? "active" : ""}
              onClick={() => setDocType("FACTURA")}
            >
              Factura
            </button>
          </div>
        </div>

        <button
          type="button"
          className="secondary-button pos-customer-button"
          onClick={() => void openCustomerDisplay()}
          title="Abrir la pantalla del cliente (con el QR de Yape) en una segunda ventana"
        >
          <Monitor size={16} />
          Abrir pantalla del cliente
          {yapeQr ? <span className="pos-customer-button-note">· QR Yape listo</span> : null}
        </button>

        <div className="pos-cart-items">
          {cart.length === 0 ? (
            <div className="pos-cart-empty">
              <ReceiptText size={30} />
              <strong>Carrito vacío</strong>
              <p>Escanea un producto o elige una presentación del catálogo.</p>
            </div>
          ) : (
            cart.map((line) => (
              <div
                className={`pos-line${line.unitId === selectedLineId ? " selected" : ""}`}
                key={line.unitId}
                data-cart-line={line.unitId}
                onClick={() => setSelectedLineId(line.unitId)}
              >
                <div className="pos-line-copy">
                  <strong>{line.productName}</strong>
                  <span>
                    {line.unitName} · {formatMoney(line.priceCents)}
                  </span>
                  <span className="pos-line-discount">
                    Desc. S/
                    <DiscountInput
                      key={`${line.unitId}:disc:${line.discountCents}`}
                      line={line}
                      onCommit={setLineDiscount}
                    />
                  </span>
                  {line.alternatives.some((unit) => unit.id !== line.unitId) ? (
                    <span className="pos-line-presentations">
                      <span className="pos-line-pres-label">Presentación:</span>
                      {line.alternatives
                        .filter((unit) => unit.id !== line.unitId)
                        .map((unit) => (
                          <button
                            key={unit.id}
                            type="button"
                            className="pos-pres-btn"
                            title={`Cambiar a ${unit.name} (la cantidad se convierte, el total no cambia)`}
                            onClick={(event) => {
                              event.stopPropagation();
                              switchPresentation(line, unit);
                            }}
                          >
                            {unit.name} · {formatMoney(unit.priceCents)}
                          </button>
                        ))}
                    </span>
                  ) : null}
                  {(() => {
                    const badge = expiryBadge(line.expiresAt);
                    return badge ? (
                      <span className={badge.className} title="Fecha de vencimiento del producto">
                        {badge.text}
                      </span>
                    ) : null;
                  })()}
                </div>
                <div className="qty-control">
                  <button
                    type="button"
                    className="icon-button tiny"
                    onClick={() => bumpQuantity(line.unitId, -line.stepMilli)}
                    title="Quitar uno"
                  >
                    <Minus size={14} />
                  </button>
                  <QtyInput
                    key={`${line.unitId}:qty:${line.qtyMilli}`}
                    line={line}
                    onCommit={setQuantity}
                  />
                  <button
                    type="button"
                    className="icon-button tiny"
                    onClick={() => bumpQuantity(line.unitId, line.stepMilli)}
                    title="Agregar uno"
                  >
                    <Plus size={14} />
                  </button>
                </div>
                <div className="pos-line-total">
                  {formatMoney(
                    Math.max(
                      0,
                      Math.round((line.priceCents * line.qtyMilli) / 1000) -
                        (line.discountCents ?? 0),
                    ),
                  )}
                </div>
                <button
                  type="button"
                  className="ghost-button danger"
                  onClick={() => removeLine(line.unitId)}
                  title="Quitar del carrito"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))
          )}
        </div>

        <div className="pos-totals">
          <div>
            <span>Subtotal</span>
            <strong>{formatMoney(totals.subtotal)}</strong>
          </div>
          <div>
            <span>IGV</span>
            <strong>{formatMoney(totals.tax)}</strong>
          </div>
          <div className="pos-grand-total">
            <span>Total</span>
            <strong>{formatMoney(totals.total)}</strong>
          </div>
        </div>

        <div className="pos-payments">
          <div className="pos-payments-header">
            <h3>Cobro</h3>
            {payments.length > 1 ? (
              <span className={remainingCents === 0 ? "ok" : "pending"}>
                {remainingCents === 0
                  ? "Pago completo"
                  : remainingCents > 0
                    ? `Falta ${formatMoney(remainingCents)}`
                    : `Sobra ${formatMoney(-remainingCents)}`}
              </span>
            ) : null}
          </div>

          {payments.map((payment) => {
            const Icon = methodIcon(payment.method);
            return (
              <div className="payment-line" key={payment.id}>
                <div className="payment-method-select">
                  <Icon size={15} />
                  <select
                    value={payment.method}
                    onChange={(event) =>
                      updatePayment(payment.id, { method: event.target.value })
                    }
                    aria-label="Medio de pago"
                  >
                    {PAYMENT_METHODS.map((method) => (
                      <option key={method.code} value={method.code}>
                        {method.label}
                      </option>
                    ))}
                  </select>
                </div>
                {payments.length === 1 ? (
                  <span className="payment-applied">
                    {formatMoney(totals.total)}
                  </span>
                ) : (
                  <div className="money-input compact">
                    <span>S/</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={payment.amount}
                      placeholder="0.00"
                      onChange={(event) =>
                        updatePayment(payment.id, {
                          amount: event.target.value,
                        })
                      }
                    />
                    <button
                      type="button"
                      className="ghost-button tiny"
                      onClick={() => fillRemaining(payment.id)}
                      title="Completar el resto"
                    >
                      Resto
                    </button>
                  </div>
                )}
                {payments.length > 1 ? (
                  <button
                    type="button"
                    className="ghost-button danger"
                    onClick={() => removePaymentLine(payment.id)}
                    title="Quitar medio de pago"
                  >
                    <Trash2 size={14} />
                  </button>
                ) : null}
              </div>
            );
          })}

          {singleCash ? (
            <div className="cash-tender">
              <label className="field">
                <span>Efectivo recibido</span>
                <div className="money-input">
                  <span>S/</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={cashReceived}
                    placeholder={centsToInput(totals.total)}
                    onChange={(event) => setCashReceived(event.target.value)}
                  />
                </div>
              </label>
              <div className="cash-quick">
                <button
                  type="button"
                  onClick={() => setCashReceived(centsToInput(totals.total))}
                >
                  Exacto
                </button>
                {[5, 10, 20, 50, 100].map((value) => (
                  <button
                    type="button"
                    key={value}
                    onClick={() => setCashReceived(String(value))}
                  >
                    {value}
                  </button>
                ))}
              </div>
              <div className="cash-change">
                <span>Vuelto</span>
                <strong>{formatMoney(changeCents)}</strong>
              </div>
            </div>
          ) : null}

          <div className="pos-payment-actions">
            <button
              type="button"
              className="ghost-button"
              onClick={addPaymentLine}
              disabled={payments.length >= 4}
            >
              <Plus size={15} />
              Agregar medio de pago
            </button>
            <button
              type="button"
              className="ghost-button"
              onClick={openQuote}
              disabled={cart.length === 0}
              title="Imprimir una cotización de esta lista (sin afectar stock ni caja)"
            >
              <FileText size={15} />
              Cotización
            </button>
          </div>

          <div className="pos-draft-row">
            <input
              type="text"
              value={draftLabel}
              onChange={(event) => setDraftLabel(event.target.value)}
              placeholder="Etiqueta del borrador (opcional)"
              aria-label="Etiqueta del borrador"
              className="pos-draft-label"
            />
            <button
              type="button"
              className="secondary-button"
              disabled={busy || cart.length === 0}
              onClick={() => void handleSaveDraft()}
              title="Guarda el carrito actual como borrador para retomarlo luego"
            >
              <Save size={15} />
              {currentDraftId ? "Actualizar borrador" : "Guardar borrador"}
            </button>
            <button
              type="button"
              className="ghost-button"
              onClick={() => { refreshDrafts(); setShowDrafts(true); }}
              title="Ver y gestionar los borradores guardados"
            >
              <FolderOpen size={15} />
              Borradores ({drafts.length})
            </button>
          </div>
          {draftNotice ? (
            <div className="inline-alert success">
              <CheckCircle2 size={16} />
              <span>{draftNotice}</span>
            </div>
          ) : null}

          {hasYape ? (
            <div className="pos-yape-preview">
              {yapeQr ? (
                <>
                  <img src={yapeQr} alt="QR de Yape para pagar" className="pos-yape-qr" />
                  <div>
                    <strong>El cliente puede pagar con Yape</strong>
                    <span>
                      Monto: {formatMoney(totals.total)} — muéstrale este QR o ábrele la pantalla del cliente.
                    </span>
                  </div>
                </>
              ) : (
                <span>QR de Yape no configurado: agrégalo en Configuración → Yape.</span>
              )}
            </div>
          ) : null}

          {docType !== "TICKET" || hasFiado ? (
            <div className="customer-fields">
              <label className="field">
                <span>
                  Cliente{hasFiado ? " *" : " (opcional)"}
                  {docType === "FACTURA" ? " — RUC requerido" : ""}
                </span>
                <input
                  type="text"
                  value={customerName}
                  list="pos-customers"
                  onChange={(event) => {
                    const value = event.target.value;
                    setCustomerName(value);
                    const match = savedCustomers.find(
                      (c) => c.name.toLowerCase() === value.trim().toLowerCase(),
                    );
                    if (match) applySavedCustomer(match);
                  }}
                  placeholder="Nombre del cliente"
                />
                <datalist id="pos-customers">
                  {savedCustomers.map((customer) => (
                    <option key={customer.id} value={customer.name}>
                      {customer.taxId ?? customer.phone ?? ""}
                    </option>
                  ))}
                </datalist>
              </label>
              <label className="field">
                <span>{docType === "FACTURA" ? "RUC *" : "DNI / RUC"}</span>
                <input
                  type="text"
                  value={customerDoc}
                  onChange={(event) => {
                    const value = event.target.value;
                    setCustomerDoc(value);
                    const match = savedCustomers.find((c) => c.taxId === value.trim());
                    if (match) applySavedCustomer(match);
                  }}
                  placeholder="Documento"
                />
              </label>
              <label className="field">
                <span>Teléfono</span>
                <input
                  type="text"
                  value={customerPhone}
                  onChange={(event) => setCustomerPhone(event.target.value)}
                  placeholder="Celular"
                />
              </label>
              <label className="field">
                <span>Dirección</span>
                <input
                  type="text"
                  value={customerAddress}
                  onChange={(event) => setCustomerAddress(event.target.value)}
                  placeholder="Dirección de entrega / facturación"
                />
              </label>
              <label className="field span-2">
                <span>Correo</span>
                <input
                  type="email"
                  value={customerEmail}
                  onChange={(event) => setCustomerEmail(event.target.value)}
                  placeholder="correo@ejemplo.com"
                />
              </label>
              <p className="field-hint span-2">
                El cliente queda guardado (por documento o nombre) para la próxima boleta, factura o venta al fiado.
              </p>
              {hasFiado ? (
                <p className="field-hint">
                  Venta al fiado: se verifica el límite de crédito del cliente y el saldo queda en Clientes → Fiado.
                </p>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <div className="inline-alert">
              <AlertTriangle size={16} />
              <span>{error}</span>
            </div>
          ) : null}

          <button
            type="button"
            className="primary-button charge-button"
            disabled={!canCharge}
            onClick={() => void handleCharge()}
          >
            <Banknote size={18} />
            {busy ? "Registrando…" : `Cobrar ${formatMoney(totals.total)}`}
          </button>
          {!session && !sessionLoading ? (
            <p className="pos-charge-hint">
              Abre la caja para poder registrar la venta.
            </p>
          ) : null}
        </div>
      </aside>

      {/* Barra fija de cobro solo en celular (CSS la muestra ≤980px) */}
      <div className="pos-mobile-bar">
        <div className="pos-mobile-total">
          <span>Total · {cart.length} producto(s)</span>
          <strong>{formatMoney(totals.total)}</strong>
        </div>
        <button
          type="button"
          className="primary-button pos-mobile-charge"
          disabled={!canCharge}
          onClick={() => void handleCharge()}
        >
          <Banknote size={18} />
          {busy ? "Registrando…" : "Cobrar"}
        </button>
      </div>

      {receipt?.detail ? (
        <div className="ticket-print-area">
          <TicketPrint detail={receipt.detail} />
        </div>
      ) : null}

      {showCreateProduct ? (
        <div className="modal-backdrop" role="presentation">
          <div className="modal product-editor-modal" role="dialog" aria-modal="true" aria-label="Crear producto">
            <button type="button" className="modal-close" onClick={() => setShowCreateProduct(false)} aria-label="Cerrar">
              <X size={18} />
            </button>
            <h2>Crear producto nuevo</h2>
            <p className="modal-subtitle">
              El código escaneado <strong className="mono">{createCode}</strong> no existe. Como eres
              Administrador/Dueño, puedes crearlo ahora y se agregará a la venta.
            </p>
            {error ? (
              <div className="inline-alert">
                <AlertTriangle size={16} />
                <span>{error}</span>
              </div>
            ) : null}
            <div className="form-grid">
              <label className="field span-2"><span>Nombre del producto *</span>
                <input autoFocus value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder="Ej. Gaseosa 500 ml" />
              </label>
              <label className="field"><span>SKU *</span>
                <input value={createSku} onChange={(e) => setCreateSku(e.target.value)} />
              </label>
              <label className="field"><span>Precio de venta (S/) *</span>
                <input type="text" inputMode="decimal" value={createPrice} onChange={(e) => setCreatePrice(e.target.value)} placeholder="0.00" />
              </label>
              <label className="field"><span>Costo neto unitario (S/)</span>
                <input type="text" inputMode="decimal" value={createCost} onChange={(e) => setCreateCost(e.target.value)} placeholder="0.00" />
              </label>
              <label className="field"><span>Stock mínimo</span>
                <input type="number" min="0" step="0.001" value={createMinStock} onChange={(e) => setCreateMinStock(e.target.value)} />
              </label>
              <label className="field"><span>Categoría</span>
                <input value={createCategory} onChange={(e) => setCreateCategory(e.target.value)} placeholder="Bebidas / Gaseosas" />
              </label>
              <label className="field"><span>Marca</span>
                <input value={createBrand} onChange={(e) => setCreateBrand(e.target.value)} />
              </label>
              <label className="field"><span>IGV</span>
                <select value={createTaxRate} onChange={(e) => setCreateTaxRate(e.target.value)}>
                  <option value="1800">Gravado 18%</option>
                  <option value="0">Exonerado 0%</option>
                </select>
              </label>
            </div>
            <p className="field-hint">
              Se creará con el código de barras escaneado, presentación UNIDAD y stock 0 (ajusta el stock
              luego desde Productos o con una compra).
            </p>
            <div className="modal-actions">
              <button type="button" className="primary-button" disabled={busy} onClick={() => void handleCreateProduct()}>
                <Plus size={16} />
                {busy ? "Creando…" : "Crear y agregar a la venta"}
              </button>
              <button type="button" className="secondary-button" onClick={() => setShowCreateProduct(false)}>
                Cancelar
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showQuote ? (
        <div className="ticket-print-area">
          <QuotePrint
            number={quoteNumber}
            customer={quoteCustomer}
            lines={cart}
            totals={totals}
          />
        </div>
      ) : null}

      {showQuote ? (
        <div className="modal-backdrop" role="presentation">
          <div className="modal drafts-modal" role="dialog" aria-modal="true" aria-label="Cotización">
            <button type="button" className="modal-close" onClick={() => setShowQuote(false)} aria-label="Cerrar">
              <X size={18} />
            </button>
            <h2>Cotización</h2>
            <p className="modal-subtitle">
              Documento informativo: no descuenta stock, no registra pago ni requiere caja abierta.
            </p>
            <label className="field">
              <span>Cliente (opcional)</span>
              <input
                type="text"
                value={quoteCustomer}
                onChange={(event) => setQuoteCustomer(event.target.value)}
                placeholder="Nombre del cliente"
              />
            </label>
            <div className="quote-preview">
              <QuotePrint
                number={quoteNumber}
                customer={quoteCustomer}
                lines={cart}
                totals={totals}
              />
            </div>
            {error ? (
              <div className="inline-alert">
                <AlertTriangle size={16} />
                <span>{error}</span>
              </div>
            ) : null}
            <div className="modal-actions">
              <button type="button" className="primary-button" onClick={() => window.print()}>
                <Printer size={16} />
                Imprimir cotización
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={() => void handleSaveQuote()}
              >
                <Save size={15} />
                {busy ? "Guardando…" : "Guardar como cotización"}
              </button>
              <button type="button" className="ghost-button" onClick={() => setShowQuote(false)}>
                Cerrar
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showScanner ? (
        <Suspense fallback={null}>
          <BarcodeScanner
            open={showScanner}
            title="Escanear producto"
            onClose={() => setShowScanner(false)}
            onDetected={async (code) => {
              // Cerrar primero: libera la cámara y evita que el alta de
              // producto (si el código no existe) se abra sobre el escáner.
              setShowScanner(false);
              await scanCode(code);
            }}
          />
        </Suspense>
      ) : null}

      {showDrafts ? (
        <div className="modal-backdrop" role="presentation">
          <div className="modal drafts-modal" role="dialog" aria-modal="true" aria-label="Borradores guardados">
            <button type="button" className="modal-close" onClick={() => setShowDrafts(false)} aria-label="Cerrar">
              <X size={18} />
            </button>
            <h2>Borradores guardados</h2>
            <p className="modal-subtitle">Carritos en espera: retómalos cuando el cliente vuelva o se libere la caja.</p>
            {drafts.length === 0 ? (
              <div className="empty-state compact">
                <FolderOpen size={30} />
                <strong>Sin borradores</strong>
                <p>Arma un carrito y pulsa «Guardar borrador» para dejarlo en espera.</p>
              </div>
            ) : (
              <div className="draft-list">
                {drafts.map((draft) => (
                  <div className="draft-row" key={draft.id}>
                    <div className="draft-row-copy">
                      <strong>{draft.label}</strong>
                      <span>
                        {draft.docType}
                        {draft.customerName ? ` · ${draft.customerName}` : ""}
                        {` · ${draft.itemCount} líneas`}
                        {draft.cashier ? ` · ${draft.cashier}` : ""}
                      </span>
                      <small>Actualizado {formatDate(draft.updatedAt)}</small>
                    </div>
                    <strong className="draft-row-total">{formatMoney(draft.totalCents)}</strong>
                    <button
                      type="button"
                      className="primary-button compact"
                      disabled={busy}
                      onClick={() => void handleLoadDraft(draft.id)}
                    >
                      Cargar
                    </button>
                    <button
                      type="button"
                      className="ghost-button danger"
                      disabled={busy}
                      title="Eliminar borrador"
                      onClick={() => void handleDeleteDraft(draft.id)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="modal-actions">
              <button type="button" className="secondary-button" onClick={() => setShowDrafts(false)}>Cerrar</button>
            </div>
          </div>
        </div>
      ) : null}

      {receipt ? (
        <div className="modal-backdrop" role="presentation">
          <div
            className="modal receipt-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Venta registrada"
          >
            <div className="receipt-icon">
              <CheckCircle2 size={30} />
            </div>
            <h2>Venta registrada</h2>
            <p className="receipt-number">{receipt.sale.number}</p>
            <div className="receipt-meta">
              <span>{receipt.sale.docType}</span>
              <span>{formatDate(receipt.sale.createdAt)}</span>
              <span>{receipt.sale.itemCount} líneas</span>
            </div>
            <div className="receipt-totals">
              <div>
                <span>Subtotal</span>
                <strong>{formatMoney(receipt.sale.subtotalCents)}</strong>
              </div>
              <div>
                <span>IGV</span>
                <strong>{formatMoney(receipt.sale.taxCents)}</strong>
              </div>
              <div className="receipt-total">
                <span>Total</span>
                <strong>{formatMoney(receipt.sale.totalCents)}</strong>
              </div>
              {receipt.changeCents > 0 ? (
                <div className="receipt-change">
                  <span>Vuelto</span>
                  <strong>{formatMoney(receipt.changeCents)}</strong>
                </div>
              ) : null}
            </div>
            <div className="modal-actions">
              {receipt.detail ? (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => window.print()}
                >
                  <Printer size={16} />
                  Imprimir ticket
                </button>
              ) : null}
              <button
                type="button"
                className="primary-button"
                onClick={() => {
                  setReceipt(null);
                  clearCustomerDisplay();
                  focusScanner();
                }}
              >
                Nueva venta
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setReceipt(null);
                  onNavigate("sales");
                }}
              >
                Ver ventas
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Inputs con texto local: permiten tipear decimales sin que el valor
 * derivado reescriba el campo a mitad de edición. Se confirma al salir
 * del campo o con Enter; el padre los remonta (key) cuando el valor
 * cambia desde fuera (±, cargar borrador, cambio de presentación).
 */
function QtyInput({
  line,
  onCommit,
}: {
  line: CartLine;
  onCommit: (unitId: string, value: string) => void;
}) {
  const [text, setText] = useState(String(line.qtyMilli / 1000));
  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => onCommit(line.unitId, text)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onCommit(line.unitId, text);
          event.currentTarget.select();
        }
      }}
      aria-label={`Cantidad de ${line.productName}`}
    />
  );
}

function DiscountInput({
  line,
  onCommit,
}: {
  line: CartLine;
  onCommit: (unitId: string, value: string) => void;
}) {
  const [text, setText] = useState(line.discountCents ? centsToInput(line.discountCents) : "");
  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      placeholder="0.00"
      onChange={(event) => setText(event.target.value)}
      onBlur={() => onCommit(line.unitId, text)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onCommit(line.unitId, text);
          event.currentTarget.select();
        }
      }}
      aria-label={`Descuento en soles para ${line.productName}`}
    />
  );
}

function QuotePrint({
  number,
  customer,
  lines,
  totals,
}: {
  number: string;
  customer: string;
  lines: CartLine[];
  totals: { subtotal: number; tax: number; total: number };
}) {
  const [settings, setSettings] = useState<Record<string, string>>({});

  useEffect(() => {
    getSettings()
      .then((entries) => {
        const map: Record<string, string> = {};
        for (const entry of entries) map[entry.key] = entry.value;
        setSettings(map);
      })
      .catch(() => undefined);
  }, []);

  const width = settings["ticket.width_mm"] === "58" ? "58mm" : "80mm";
  const header = settings["ticket.header"] || settings["company.name"] || "Fabamarket";
  const footer = settings["ticket.footer"] || "¡Gracias por su cotización!";
  const taxId = settings["company.tax_id"] || "";
  const validity = new Intl.DateTimeFormat("es-PE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));
  const issued = new Intl.DateTimeFormat("es-PE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date());

  return (
    <div className="ticket-paper" style={{ width }}>
      <div className="ticket-center">
        <strong className="ticket-title">{header}</strong>
        {taxId ? <span>RUC {taxId}</span> : null}
      </div>
      <div className="ticket-rule" />
      <div className="ticket-center">
        <strong>COTIZACIÓN</strong>
        <span>{number}</span>
        <span>Emitida: {issued}</span>
        <span>Vigencia: {validity} (7 días)</span>
        {customer.trim() ? <span>Cliente: {customer.trim()}</span> : null}
      </div>
      <div className="ticket-rule" />
      <div className="ticket-lines">
        {lines.map((line) => {
          const gross = Math.round((line.priceCents * line.qtyMilli) / 1000);
          const net = Math.max(0, gross - (line.discountCents ?? 0));
          return (
            <div className="ticket-line" key={line.unitId}>
              <span className="ticket-line-desc">
                {line.factorMilli > 1000
                  ? `${line.productName} (${line.unitName})`
                  : line.productName}
              </span>
              <span>
                {formatQty(line.qtyMilli)} × {formatMoney(line.priceCents)}
                {line.discountCents > 0 ? ` (desc. ${formatMoney(line.discountCents)})` : ""}
              </span>
              <strong>{formatMoney(net)}</strong>
            </div>
          );
        })}
      </div>
      <div className="ticket-rule" />
      <div className="ticket-totals">
        <div><span>Subtotal</span><strong>{formatMoney(totals.subtotal)}</strong></div>
        <div><span>IGV</span><strong>{formatMoney(totals.tax)}</strong></div>
        <div className="ticket-grand"><span>TOTAL</span><strong>{formatMoney(totals.total)}</strong></div>
      </div>
      <div className="ticket-rule" />
      <p className="ticket-center ticket-footer-text">{footer}</p>
      <p className="ticket-center">Documento sin valor fiscal — cotización informativa.</p>
    </div>
  );
}

function PosProductRow({
  product,
  showStock,
  onAdd,
}: {
  product: PosProduct;
  showStock: boolean;
  onAdd: (unit: PosUnit) => void;
}) {
  const baseUnit =
    product.units.find((unit) => unit.isDefault) ?? product.units[0];
  const extras = product.units.filter((unit) => !unit.isDefault);
  const isOut = product.stockMilli <= 0;

  return (
    <article className="pos-result">
      <div className="pos-result-main">
        <div className="pos-result-copy">
          <strong>{product.name}</strong>
          <span>
            {product.sku}
            {product.barcode ? ` · ${product.barcode}` : ""}
          </span>
        </div>
        <div className="pos-result-side">
          {showStock ? (
            <span className={`stock-pill${isOut ? " out" : ""}`}>
              {formatQty(product.stockMilli)} {product.unit.toLowerCase()}
            </span>
          ) : null}
          {baseUnit ? (
            <button
              type="button"
              className="add-button"
              onClick={() => onAdd(baseUnit)}
              title={`Agregar ${product.name}`}
            >
              <Plus size={16} />
              {formatMoney(baseUnit.priceCents)}
            </button>
          ) : null}
        </div>
      </div>
      {extras.length > 0 ? (
        <div className="pos-result-units">
          {extras.map((unit) => (
            <button
              type="button"
              key={unit.id}
              className="unit-chip"
              onClick={() => onAdd(unit)}
            >
              {unit.name} · {formatMoney(unit.priceCents)}
            </button>
          ))}
        </div>
      ) : null}
    </article>
  );
}
