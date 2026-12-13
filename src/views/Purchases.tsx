import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  FileText,
  PackageSearch,
  Plus,
  QrCode,
  ReceiptText,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from "lucide-react";
import {
  addPurchasePayment,
  createPurchase,
  findPosProductByBarcode,
  getPurchaseDetail,
  listPurchases,
  listSuppliers,
  searchPosProducts,
} from "../api";
import {
  centsToInput,
  formatCost,
  formatDate,
  formatMoney,
  formatPercent,
  formatQty,
  marginClass,
  microsToInput,
  parseCostToMicros,
  parseMoneyToCents,
} from "../format";
import type { PosProduct, PosUnit, PurchaseDetail, PurchaseRow, SupplierRow } from "../types";

const BarcodeScanner = lazy(() => import("../components/BarcodeScanner"));

type DraftLine = {
  key: string;
  productUnitId: string;
  label: string;
  qtyMilli: number;
  /** Costo unitario de factura (con IGV si el documento lo trae), en micros por presentación. */
  unitCostMicros: number;
  /** Precio de venta vigente de la presentación al agregar la línea (centavos). */
  salePriceCents: number;
  /** Nuevo precio de venta a aplicar al registrar la compra, si se pidió. */
  newSalePriceCents: number | null;
  taxRateBps: number;
  expiresAt: string;
};

type EntryMode = "total" | "unit";

type InvoiceQrData = {
  taxId: string | null;
  docType: string | null;
  documentNumber: string | null;
  totalCents: number | null;
  taxCents: number | null;
  date: string | null;
  raw: string;
};

const SUNAT_DOC_TYPES: Record<string, string> = {
  "01": "FACTURA",
  "03": "BOLETA",
  FACTURA: "FACTURA",
  BOLETA: "BOLETA",
};

function looksLikeDate(text: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) || /^\d{2}\/\d{2}\/\d{4}$/.test(text);
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

/**
 * Lee el QR de una factura electrónica SUNAT (o un QR en JSON/texto libre).
 * Formato clásico SUNAT: RUC|tipo(01/03)|serie|número|IGV|total|fecha|doc.cliente|…
 * Solo se toma el total cuando el formato calza completo, para no comparar
 * contra un monto equivocado; el resto son extracciones conservadoras.
 */
export function parseInvoiceQr(rawCode: string): InvoiceQrData {
  const raw = rawCode.trim();
  const empty: InvoiceQrData = {
    taxId: null,
    docType: null,
    documentNumber: null,
    totalCents: null,
    taxCents: null,
    date: null,
    raw,
  };
  if (!raw) return empty;

  // QR en JSON (algunos emisores/facturadores).
  if (raw.startsWith("{")) {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const typeRaw = pickString(obj, ["tipo", "docType", "tipoDocumento", "type"]);
      const serie = pickString(obj, ["serie", "series", "prefix"]);
      const numero = pickString(obj, ["numero", "número", "number", "correlativo"]);
      const totalRaw = pickString(obj, ["total", "montoTotal", "importeTotal", "totalCents"]);
      const taxRaw = pickString(obj, ["igv", "tax", "impuesto"]);
      return {
        taxId: pickString(obj, ["ruc", "supplierTaxId", "taxId", "rucEmisor", "emisorRuc"]),
        docType: typeRaw ? (SUNAT_DOC_TYPES[typeRaw.trim().toUpperCase()] ?? null) : null,
        documentNumber: serie && numero ? `${serie.toUpperCase()}-${numero}` : pickString(obj, ["documentNumber", "numeroDocumento"]),
        totalCents: totalRaw && obj.totalCents !== undefined ? Math.round(Number(totalRaw)) : totalRaw ? parseMoneyToCents(totalRaw) : null,
        taxCents: taxRaw ? parseMoneyToCents(taxRaw) : null,
        date: pickString(obj, ["fecha", "date", "fechaEmision"]),
        raw,
      };
    } catch {
      // No era JSON válido: sigue el parser de texto.
    }
  }

  const parts = raw.split("|").map((part) => part.trim());
  const isSunatShape =
    parts.length >= 7 &&
    /^\d{11}$/.test(parts[0]) &&
    SUNAT_DOC_TYPES[parts[1].toUpperCase()] !== undefined &&
    /^[A-Z]\d{3}$/i.test(parts[2]) &&
    /^\d+$/.test(parts[3]);
  if (isSunatShape) {
    return {
      taxId: parts[0],
      docType: SUNAT_DOC_TYPES[parts[1].toUpperCase()],
      documentNumber: `${parts[2].toUpperCase()}-${parts[3]}`,
      taxCents: parseMoneyToCents(parts[4]) || null,
      totalCents: looksLikeDate(parts[6]) ? parseMoneyToCents(parts[5]) || null : null,
      date: looksLikeDate(parts[6]) ? parts[6] : null,
      raw,
    };
  }

  // Respaldo conservador para texto libre (URIs, QRs de otros emisores).
  const taxId = raw.match(/\b(\d{11})\b/)?.[1] ?? null;
  const docMatch = raw.match(/\b([A-Za-z]\d{3})[\s\-]*(\d{4,})\b/);
  const documentNumber = docMatch ? `${docMatch[1].toUpperCase()}-${docMatch[2]}` : null;
  const serieLetter = docMatch?.[1]?.[0]?.toUpperCase();
  const totalMatch = raw.match(/total(?:\s+a\s+pagar)?\s*[:=]?\s*(?:S\/\s*)?([\d.,]+)/i);
  return {
    taxId,
    docType: serieLetter === "F" ? "FACTURA" : serieLetter === "B" ? "BOLETA" : null,
    documentNumber,
    totalCents: totalMatch ? parseMoneyToCents(totalMatch[1]) || null : null,
    taxCents: null,
    date: raw.match(/\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4}/)?.[0] ?? null,
    raw,
  };
}

type OcrCandidate = {
  id: string;
  raw: string;
  searchText: string;
  product: PosProduct | null;
  unitId: string;
  qty: string;
  total: string;
  include: boolean;
  searching: boolean;
};

const OCR_SKIP_WORDS = /^(total|subtotal|igv|descuento|pago|vuelto|cambio|total a pagar|importe total|son)$/i;

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Convierte el texto OCR de una factura en líneas candidatas: limpia
 * presentaciones ("500ML"), toma cantidad y total desde los números del
 * final de la línea y deja el texto para buscar el producto en el catálogo.
 * Es una propuesta: la persona revisa cada línea antes de agregarla.
 */
export function parseOcrLines(text: string): Array<{ raw: string; searchText: string; qty: string; total: string }> {
  const out: Array<{ raw: string; searchText: string; qty: string; total: string }> = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const raw = rawLine.trim();
    if (!raw) continue;
    const withoutSizes = raw.replace(/\b\d+(?:[.,]\d+)?\s*(ml|cc|lt|ltr|litros?|g|gr|kg|oz)\b/gi, " ");
    const searchText = withoutSizes
      .replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9 ]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const wordsOnly = searchText.replace(/\d+/g, "").trim();
    if (wordsOnly.length < 4) continue;
    // Encabezados y totales de la factura no son productos.
    if (/\b[A-Za-z]\d{3}-\d{4,}\b/.test(raw)) continue;
    if (/^(factura|boleta|nota de|ruc|cliente|proveedor|direccion|telefono|fono|fecha|emisor|razon|nombre|destino|guia)/i.test(wordsOnly)) continue;
    const normalizedWords = normalizeForMatch(wordsOnly).split(/\s+/).filter(Boolean);
    const totalWords = ["total", "subtotal", "igv", "pago", "vuelto", "cambio", "descuento", "s", "a", "pagar", "importe", "son"];
    if (normalizedWords.length > 0 && normalizedWords.every((w) => totalWords.includes(w) || OCR_SKIP_WORDS.test(w))) continue;

    const numbers = (withoutSizes.match(/\d+(?:[.,]\d+)?/g) ?? [])
      .map((n) => Number(n.replace(",", ".")))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (!numbers.length) continue;

    let qty = numbers[0];
    let total: number | null = null;
    if (numbers.length >= 3) {
      total = numbers[numbers.length - 1];
    } else if (numbers.length === 2) {
      total = Number.isInteger(numbers[1]) ? numbers[1] : qty * numbers[1];
    }
    if (!(qty > 0) || qty > 100_000) continue;

    out.push({
      raw,
      searchText: withoutSizes,
      qty: String(qty),
      total: total !== null && total > 0 ? centsToInput(Math.round(total * 100)) : "",
    });
  }
  return out;
}

function bestOcrMatch(productName: string, candidates: PosProduct[]): PosProduct | null {
  if (!candidates.length) return null;
  const needleWords = normalizeForMatch(productName).split(/\s+/).filter((w) => w.length > 2);
  let best: PosProduct | null = null;
  let bestScore = -1;
  for (const candidate of candidates) {
    const name = normalizeForMatch(candidate.name);
    const score = needleWords.reduce((acc, word) => (name.includes(word) ? acc + 1 : acc), 0);
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

let lineSeq = 0;

/** Costo/precio/utilidad de una presentación. La utilidad y el margen se
 *  calculan netos de IGV, igual que el margen del catálogo: precio de venta
 *  neto menos costo neto (el IGV del costo se recupera como crédito fiscal). */
function economics(unitCostMicros: number, salePriceCents: number, taxRateBps: number, qtyMilli: number) {
  const netUnitMicros =
    taxRateBps > 0 ? Math.round((unitCostMicros * 10_000) / (10_000 + taxRateBps)) : unitCostMicros;
  const netSaleCents = taxRateBps > 0 ? salePriceCents / (1 + taxRateBps / 10_000) : salePriceCents;
  const utilityUnitCents = netSaleCents - netUnitMicros / 10_000;
  const marginBps = netSaleCents > 0 ? Math.round((utilityUnitCents / netSaleCents) * 10_000) : null;
  const totalCents = Math.round(((qtyMilli * unitCostMicros) / 1000 / 10_000));
  const utilityTotalCents = Math.round(utilityUnitCents * (qtyMilli / 1000));
  return { netUnitMicros, netSaleCents, utilityUnitCents, marginBps, totalCents, utilityTotalCents };
}

export function Purchases() {
  const [supplierName, setSupplierName] = useState("");
  const [supplierTaxId, setSupplierTaxId] = useState("");
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [docType, setDocType] = useState("FACTURA");
  const [documentNumber, setDocumentNumber] = useState("");
  const [notes, setNotes] = useState("");
  const [invoiceScan, setInvoiceScan] = useState<InvoiceQrData | null>(null);
  const [showInvoiceScanner, setShowInvoiceScanner] = useState(false);
  const [showQrPaste, setShowQrPaste] = useState(false);
  const [qrPaste, setQrPaste] = useState("");
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(0);
  const [ocrReview, setOcrReview] = useState<OcrCandidate[] | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const ocrFileRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PosProduct[]>([]);
  const [selected, setSelected] = useState<PosProduct | null>(null);
  const [selectedUnitId, setSelectedUnitId] = useState("");
  const [showScanner, setShowScanner] = useState(false);
  const [entryMode, setEntryMode] = useState<EntryMode>("total");
  const [qtyInput, setQtyInput] = useState("1");
  const [totalInput, setTotalInput] = useState("");
  const [costInput, setCostInput] = useState("");
  const [expiryInput, setExpiryInput] = useState("");
  const [marginInput, setMarginInput] = useState("30");
  const [salePriceInput, setSalePriceInput] = useState("");
  const [salePriceTouched, setSalePriceTouched] = useState(false);
  const [updateSalePrice, setUpdateSalePrice] = useState(false);

  const [lines, setLines] = useState<DraftLine[]>([]);
  const [history, setHistory] = useState<PurchaseRow[]>([]);
  const [detail, setDetail] = useState<PurchaseDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState("EFECTIVO");

  const totals = useMemo(() => {
    let grossCents = 0;
    let taxCents = 0;
    for (const line of lines) {
      const grossMicros = (line.qtyMilli * line.unitCostMicros) / 1000;
      const gross = Math.round(grossMicros / 10_000);
      grossCents += gross;
      if (line.taxRateBps > 0) {
        taxCents += Math.round((gross * line.taxRateBps) / (10_000 + line.taxRateBps));
      }
    }
    return { totalCents: grossCents, taxCents, subtotalCents: grossCents - taxCents };
  }, [lines]);

  const loadHistory = useCallback(() => {
    setLoading(true);
    Promise.all([listPurchases(30), listSuppliers().catch(() => [] as SupplierRow[])])
      .then(([rows, supplierRows]) => {
        setHistory(rows);
        setSuppliers(supplierRows);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setLoading(false));
  }, []);

  function handleSupplierName(value: string) {
    setSupplierName(value);
    const match = suppliers.find(
      (s) => s.name.toLowerCase() === value.trim().toLowerCase(),
    );
    if (match?.taxId) {
      setSupplierTaxId(match.taxId);
    }
  }

  function applyParsedInvoice(parsed: InvoiceQrData): string[] {
    const found: string[] = [];
    if (parsed.docType) {
      setDocType(parsed.docType);
      found.push(parsed.docType.toLowerCase());
    }
    if (parsed.documentNumber) {
      setDocumentNumber(parsed.documentNumber);
      found.push(parsed.documentNumber);
    }
    if (parsed.taxId) {
      setSupplierTaxId(parsed.taxId);
      const known = suppliers.find((s) => s.taxId === parsed.taxId);
      if (known) setSupplierName(known.name);
      found.push(`RUC ${parsed.taxId}${known ? ` (${known.name})` : ""}`);
    }
    if (parsed.totalCents !== null) {
      found.push(`total ${formatMoney(parsed.totalCents)}`);
    }
    if (found.length) {
      setInvoiceScan(parsed);
    }
    return found;
  }

  function applyInvoiceQr(rawCode: string) {
    const found = applyParsedInvoice(parseInvoiceQr(rawCode));
    if (!found.length) {
      setError("No se reconocieron datos de factura en ese QR. Apunta al QR impreso en la factura o pega su contenido.");
      return;
    }
    setError(null);
    setNotice(
      `Factura escaneada: ${found.join(" · ")}. Revisa los datos y agrega los productos.`,
    );
  }

  const selectedUnit = selected?.units.find((u) => u.id === selectedUnitId) ?? null;
  const taxRateBps = selected?.taxRateBps ?? 0;
  const qtyValue = Number(qtyInput.replace(",", ".")) || 0;
  const qtyMilli = Math.round(qtyValue * 1000);

  // Costo/precio según el modo de ingreso: por precio total de la factura
  // (unidades totales + precio total → costo unitario) o por costo unitario.
  const enteredTotalCents = parseMoneyToCents(totalInput);
  const enteredUnitCostMicros =
    entryMode === "total"
      ? qtyMilli > 0 && enteredTotalCents > 0
        ? Math.round(((enteredTotalCents * 10_000) * 1000) / qtyMilli)
        : 0
      : parseCostToMicros(costInput);
  const enteredLineTotalCents =
    qtyMilli > 0 && enteredUnitCostMicros > 0
      ? Math.round(((qtyMilli * enteredUnitCostMicros) / 1000) / 10_000)
      : 0;
  const entered = economics(
    enteredUnitCostMicros,
    selectedUnit?.priceCents ?? 0,
    taxRateBps,
    qtyMilli,
  );

  // Precio de venta sugerido para el margen deseado (neto de IGV y luego
  // reexpresado con IGV, que es el precio que paga el cliente).
  const desiredMarginPct = Number(marginInput.replace(",", ".")) || 0;
  const suggestedSalePriceCents =
    entered.netUnitMicros > 0 && desiredMarginPct >= 0 && desiredMarginPct < 100
      ? Math.round(
          (entered.netUnitMicros / 10_000 / (1 - desiredMarginPct / 100)) *
            (1 + taxRateBps / 10_000),
        )
      : 0;

  useEffect(() => {
    if (!salePriceTouched && suggestedSalePriceCents > 0) {
      setSalePriceInput(centsToInput(suggestedSalePriceCents));
    }
  }, [suggestedSalePriceCents, salePriceTouched]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      searchPosProducts(query.trim(), 12)
        .then((items) => {
          if (!cancelled) setResults(items);
        })
        .catch(() => undefined);
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  function resetEntryForm() {
    setSelected(null);
    setQuery("");
    setQtyInput("1");
    setTotalInput("");
    setCostInput("");
    setExpiryInput("");
    setMarginInput("30");
    setSalePriceInput("");
    setSalePriceTouched(false);
    setUpdateSalePrice(false);
    // Listo para el siguiente código de barras (lector USB o cámara): rápido.
    window.setTimeout(() => searchRef.current?.focus(), 0);
  }

  function pickProduct(product: PosProduct) {
    setSelected(product);
    const base = product.units.find((u) => u.isDefault) ?? product.units[0];
    setSelectedUnitId(base?.id ?? "");
    setExpiryInput(product.expiresAt ?? "");
    setSalePriceTouched(false);
    setUpdateSalePrice(false);
    setError(null);
    setQuery(product.name);
    setResults([]);
  }

  function switchEntryMode(next: EntryMode) {
    if (next === entryMode) return;
    if (next === "unit" && enteredUnitCostMicros > 0) {
      setCostInput(microsToInput(enteredUnitCostMicros));
    }
    if (next === "total" && enteredLineTotalCents > 0) {
      setTotalInput(centsToInput(enteredLineTotalCents));
    }
    setEntryMode(next);
  }

  function submitLineOnEnter(event: React.KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      addLine();
    }
  }

  function appendDraftLine(args: {
    product: PosProduct;
    unit: PosUnit;
    qtyMilli: number;
    unitCostMicros: number;
    salePriceCents: number;
    newSalePriceCents: number | null;
    expiresAt: string;
  }) {
    lineSeq += 1;
    setLines((current) => [
      ...current,
      {
        key: `line-${lineSeq}`,
        productUnitId: args.unit.id,
        label:
          args.unit.factorMilli > 1000
            ? `${args.product.name} (${args.unit.name})`
            : args.product.name,
        qtyMilli: args.qtyMilli,
        unitCostMicros: args.unitCostMicros,
        salePriceCents: args.salePriceCents,
        newSalePriceCents: args.newSalePriceCents,
        taxRateBps: args.product.taxRateBps,
        expiresAt: args.expiresAt,
      },
    ]);
  }

  async function handleOcrPhoto(file: File) {
    setOcrBusy(true);
    setOcrProgress(0);
    setError(null);
    setNotice(null);
    try {
      const Tesseract = await import("tesseract.js");
      const result = await Tesseract.recognize(file, "spa", {
        logger: (message: { status: string; progress?: number }) => {
          if (message.status === "recognizing text") {
            setOcrProgress(Math.round((message.progress ?? 0) * 100));
          }
        },
      });
      const text = result.data.text ?? "";
      if (!text.trim()) throw new Error("la foto no contiene texto legible");

      // Encabezado: mismos campos que el QR (RUC, documento, total).
      applyParsedInvoice(parseInvoiceQr(text));

      const rawLines = parseOcrLines(text);
      if (!rawLines.length) {
        setError(
          "Se leyó la foto pero no se detectaron líneas de productos con cantidades. Toma una foto más recta, cercana y con buena luz, o carga las líneas manualmente.",
        );
        return;
      }

      const candidates: OcrCandidate[] = rawLines.map((line, index) => ({
        id: `ocr-${index}`,
        raw: line.raw,
        searchText: line.searchText,
        product: null,
        unitId: "",
        qty: line.qty,
        total: line.total,
        include: false,
        searching: true,
      }));
      setOcrReview(candidates);

      // Identifica cada línea en el catálogo (nombre, SKU o código).
      for (const candidate of candidates) {
        const results = await searchPosProducts(candidate.searchText, 6).catch(() => [] as PosProduct[]);
        const product = bestOcrMatch(candidate.searchText, results) ?? results[0] ?? null;
        const unit = product?.units.find((u) => u.isDefault) ?? product?.units[0];
        setOcrReview((current) =>
          current
            ? current.map((entry) =>
                entry.id === candidate.id
                  ? {
                      ...entry,
                      product,
                      unitId: unit?.id ?? "",
                      include: Boolean(product),
                      searching: false,
                    }
                  : entry,
              )
            : current,
        );
      }
    } catch (reason: unknown) {
      setError(
        `No se pudo leer la foto como texto (${reason instanceof Error ? reason.message : String(reason)}). ` +
          "La primera lectura necesita conexión a internet para descargar el motor OCR. Revisa luz y enfoque, o usa «Escanear factura» (QR).",
      );
    } finally {
      setOcrBusy(false);
      setOcrProgress(0);
    }
  }

  function applyOcrReview() {
    if (!ocrReview) return;
    let added = 0;
    const problems: string[] = [];
    for (const candidate of ocrReview) {
      if (!candidate.include) continue;
      const product = candidate.product;
      const unit = product?.units.find((u) => u.id === candidate.unitId) ?? product?.units[0];
      const qtyMilli = Math.round((Number(candidate.qty.replace(",", ".")) || 0) * 1000);
      const totalCents = parseMoneyToCents(candidate.total);
      if (!product || !unit || qtyMilli <= 0 || totalCents <= 0) {
        problems.push(candidate.raw);
        continue;
      }
      appendDraftLine({
        product,
        unit,
        qtyMilli,
        unitCostMicros: Math.round(((totalCents * 10_000) * 1000) / qtyMilli),
        salePriceCents: unit.priceCents,
        newSalePriceCents: null,
        expiresAt: "",
      });
      added += 1;
    }
    setOcrReview(null);
    if (added > 0) {
      setNotice(
        `Se agregaron ${added} línea(s) desde la foto. Revisa cantidades y totales, y registra la recepción cuando estén correctos.`,
      );
    }
    if (problems.length > 0) {
      setError(`No se agregaron ${problems.length} línea(s) por falta de producto, cantidad o total: ${problems.join(" · ")}`);
    }
  }

  function addLine() {
    if (!selected || !selectedUnitId) {
      setError("Busca y elige un producto de la lista.");
      return;
    }
    const unit = selected.units.find((u) => u.id === selectedUnitId);
    if (!unit) return;
    if (qtyMilli <= 0) {
      setError("Las unidades totales deben ser mayores que cero.");
      return;
    }
    if (entryMode === "total" && enteredTotalCents <= 0) {
      setError("Ingresa el precio total de esta línea en la factura. El costo unitario se calcula solo: precio total ÷ unidades.");
      return;
    }
    if (entryMode === "unit" && enteredUnitCostMicros <= 0) {
      setError("Ingresa el costo unitario de la presentación.");
      return;
    }
    const intendedSalePriceCents = updateSalePrice ? parseMoneyToCents(salePriceInput) : null;
    if (updateSalePrice && (intendedSalePriceCents === null || intendedSalePriceCents <= 0)) {
      setError("Ingresa el nuevo precio de venta o desmarca «actualizar precio de venta».");
      return;
    }
    setError(null);
    appendDraftLine({
      product: selected,
      unit,
      qtyMilli,
      unitCostMicros: enteredUnitCostMicros,
      salePriceCents: intendedSalePriceCents ?? unit.priceCents,
      newSalePriceCents: intendedSalePriceCents,
      expiresAt: expiryInput,
    });
    resetEntryForm();
  }

  async function handleReceive() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await createPurchase({
        supplierName: supplierName.trim() || null,
        supplierTaxId: supplierTaxId.trim() || null,
        docType,
        documentNumber: documentNumber.trim() || null,
        notes: notes.trim() || null,
        items: lines.map((line) => ({
          productUnitId: line.productUnitId,
          qtyMilli: line.qtyMilli,
          unitCostMicros: line.unitCostMicros,
          expiresAt: line.expiresAt.trim() || null,
          salePriceCents: line.newSalePriceCents,
        })),
      });
      setNotice(`Compra ${created.number} registrada: stock, costo promedio y precios de venta actualizados.`);
      setLines([]);
      setSupplierName("");
      setSupplierTaxId("");
      setDocumentNumber("");
      setNotes("");
      setInvoiceScan(null);
      setDetail(created);
      loadHistory();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  function openDetail(purchaseId: string) {
    setError(null);
    getPurchaseDetail(purchaseId)
      .then((next) => {
        setDetail(next);
        setPayAmount(centsToInput(next.balanceCents));
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }

  async function handlePayment() {
    if (!detail) return;
    const amount = parseMoneyToCents(payAmount);
    if (amount <= 0) {
      setError("Ingresa el monto del pago.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await addPurchasePayment(detail.id, amount, payMethod);
      setDetail(updated);
      setNotice(`Pago de ${formatMoney(amount)} registrado en la compra ${updated.number}.`);
      loadHistory();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  const baseUnitsReceivedMilli =
    selectedUnit && qtyMilli > 0 ? Math.trunc((qtyMilli * selectedUnit.factorMilli) / 1000) : 0;

  return (
    <div className="page-stack">
      <section className="toolbar-card">
        <div>
          <h2 className="section-title"><ShoppingCart size={19} /> Nueva compra</h2>
          <p className="section-subtitle">Recepción de mercadería desde la factura: suma stock, calcula el costo unitario desde el precio total y deja la cuenta por pagar.</p>
        </div>
        <div className="toolbar-actions">
          <button
            type="button"
            className="primary-button"
            onClick={() => { setError(null); setShowInvoiceScanner(true); }}
            title="Leer el QR SUNAT de la factura con la cámara o una foto"
          >
            <QrCode size={16} /> Escanear factura
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={ocrBusy}
            onClick={() => ocrFileRef.current?.click()}
            title="Tomar o elegir una foto de la factura para leer su texto (OCR)"
          >
            <FileText size={16} /> {ocrBusy ? `Leyendo foto… ${ocrProgress}%` : "Foto de factura"}
          </button>
          <input
            ref={ocrFileRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void handleOcrPhoto(file);
            }}
          />
          <button type="button" className="secondary-button" onClick={loadHistory} disabled={loading}>
            <RefreshCw size={16} className={loading ? "spin" : ""} /> Actualizar
          </button>
        </div>
      </section>

      {error ? <div className="inline-alert"><AlertTriangle size={16} /><span>{error}</span></div> : null}
      {notice ? <div className="inline-alert success"><CheckCircle2 size={16} /><span>{notice}</span></div> : null}

      <div className="purchase-grid">
        <section className="card">
          <div className="card-header">
            <div><h2>Datos de la compra</h2><p>Proveedor y documento de respaldo.</p></div>
          </div>
          <div className="form-grid">
            <label className="field"><span>Proveedor</span>
              <input value={supplierName} onChange={(e) => handleSupplierName(e.target.value)} placeholder="Nombre del proveedor" list="purchase-suppliers" />
              <datalist id="purchase-suppliers">
                {suppliers.map((supplier) => (
                  <option key={supplier.id} value={supplier.name}>
                    {(supplier.taxId ?? "") + (supplier.purchasesCount ? ` · ${supplier.purchasesCount} compras` : "")}
                  </option>
                ))}
              </datalist>
            </label>
            <label className="field"><span>RUC / documento</span>
              <input value={supplierTaxId} onChange={(e) => setSupplierTaxId(e.target.value)} placeholder="2010…" />
            </label>
            <label className="field"><span>Tipo de documento</span>
              <select value={docType} onChange={(e) => setDocType(e.target.value)}>
                <option value="FACTURA">Factura</option>
                <option value="BOLETA">Boleta</option>
                <option value="TICKET">Ticket / nota interna</option>
              </select>
            </label>
            <label className="field"><span>N.º de documento</span>
              <input value={documentNumber} onChange={(e) => setDocumentNumber(e.target.value)} placeholder="F001-000123" />
            </label>
            <label className="field span-2"><span>Observaciones</span>
              <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ej. faltó 1 caja, se descuenta después…" />
            </label>
          </div>
          <p className="field-hint">
            Los proveedores se guardan automáticamente al registrar la compra y aparecen como sugerencia la próxima vez ({suppliers.length} guardados).
          </p>

          {invoiceScan ? (
            <div className="invoice-scan-summary" role="status">
              <CheckCircle2 size={16} />
              <span>
                <strong>Factura escaneada:</strong>{" "}
                {invoiceScan.docType ?? docType}
                {invoiceScan.documentNumber ? ` ${invoiceScan.documentNumber}` : ""}
                {invoiceScan.taxId ? ` · RUC ${invoiceScan.taxId}` : ""}
                {invoiceScan.totalCents !== null ? ` · Total ${formatMoney(invoiceScan.totalCents)}` : ""}
                {invoiceScan.date ? ` · ${invoiceScan.date}` : ""}
              </span>
              <button
                type="button"
                className="ghost-button tiny invoice-scan-clear"
                onClick={() => setInvoiceScan(null)}
                title="Quitar la vinculación con la factura escaneada (los datos quedan escritos)"
              >
                <X size={14} /> Quitar
              </button>
            </div>
          ) : null}

          <div className="qr-paste-row">
            <button
              type="button"
              className="ghost-button tiny"
              onClick={() => setShowQrPaste((v) => !v)}
              aria-expanded={showQrPaste}
            >
              <ClipboardPaste size={14} /> {showQrPaste ? "Ocultar pegado de QR" : "Pegar contenido del QR"}
            </button>
            {showQrPaste ? (
              <>
                <input
                  type="text"
                  value={qrPaste}
                  onChange={(e) => setQrPaste(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && qrPaste.trim()) {
                      applyInvoiceQr(qrPaste);
                      setQrPaste("");
                    }
                  }}
                  placeholder="Pega el texto del QR de la factura y pulsa Enter…"
                  aria-label="Contenido del QR de la factura"
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="secondary-button tiny-button"
                  disabled={!qrPaste.trim()}
                  onClick={() => {
                    applyInvoiceQr(qrPaste);
                    setQrPaste("");
                  }}
                >
                  Aplicar
                </button>
              </>
            ) : null}
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <div><h2>Agregar productos</h2><p>Busca por nombre, SKU, con la cámara o leyendo el código de barras.</p></div>
          </div>
          <div className="search-box">
            <Search size={18} />
            <input ref={searchRef} type="search" value={query} onChange={(e) => { setQuery(e.target.value); setSelected(null); }} placeholder="Buscar producto o escanear…" aria-label="Buscar producto para compra" />
            <button
              type="button"
              className="icon-button"
              onClick={() => { setError(null); setShowScanner(true); }}
              title="Escanear el código de barras con la cámara"
              aria-label="Escanear código de barras con la cámara"
            >
              <Camera size={18} />
            </button>
          </div>
          {!selected && results.length > 0 ? (
            <div className="purchase-results">
              {results.map((product) => {
                const base = product.units.find((u) => u.isDefault) ?? product.units[0];
                return (
                  <button type="button" key={product.id} className="purchase-result" onClick={() => pickProduct(product)}>
                    <span>
                      <strong>{product.name}</strong>
                      <small>
                        {product.sku} · stock {formatQty(product.stockMilli)} {product.unit.toLowerCase()}
                        {base ? ` · venta ${formatMoney(base.priceCents)} · costo ${formatCost(base.costMicros)}` : ""}
                      </small>
                    </span>
                    <Plus size={16} />
                  </button>
                );
              })}
            </div>
          ) : null}
          {selected ? (
            <div className="purchase-pick">
              <label className="field"><span>Presentación</span>
                <select
                  value={selectedUnitId}
                  onChange={(e) => { setSelectedUnitId(e.target.value); setSalePriceTouched(false); }}
                >
                  {selected.units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name} · venta {formatMoney(unit.priceCents)} · costo {formatCost(unit.costMicros)}
                    </option>
                  ))}
                </select>
              </label>

              <div className="entry-mode-toggle" role="group" aria-label="Modo de ingreso de la línea">
                <button
                  type="button"
                  className={entryMode === "total" ? "active" : ""}
                  onClick={() => switchEntryMode("total")}
                  aria-pressed={entryMode === "total"}
                >
                  <ReceiptText size={15} /> Precio total (factura)
                </button>
                <button
                  type="button"
                  className={entryMode === "unit" ? "active" : ""}
                  onClick={() => switchEntryMode("unit")}
                  aria-pressed={entryMode === "unit"}
                >
                  Costo unitario
                </button>
              </div>

              <label className="field">
                <span>{entryMode === "total" ? "Unidades totales recibidas" : "Cantidad recibida"}</span>
                <input type="text" inputMode="decimal" value={qtyInput} onChange={(e) => setQtyInput(e.target.value)} onKeyDown={submitLineOnEnter} placeholder="24" />
              </label>
              {entryMode === "total" ? (
                <label className="field">
                  <span>Precio total de la línea en la factura (S/)</span>
                  <input type="text" inputMode="decimal" value={totalInput} onChange={(e) => setTotalInput(e.target.value)} onKeyDown={submitLineOnEnter} placeholder="48.00" autoFocus />
                </label>
              ) : (
                <label className="field">
                  <span>Costo unitario (S/)</span>
                  <input type="text" inputMode="decimal" value={costInput} onChange={(e) => setCostInput(e.target.value)} onKeyDown={submitLineOnEnter} placeholder="0.0000" autoFocus />
                </label>
              )}
              <label className="field"><span>Vencimiento (opcional)</span>
                <input type="date" value={expiryInput} onChange={(e) => setExpiryInput(e.target.value)} />
              </label>

              <div className="purchase-current-prices" aria-live="polite">
                {entryMode === "total" ? (
                  <div>
                    <span>Costo unitario calculado</span>
                    <strong>{enteredUnitCostMicros > 0 ? formatCost(enteredUnitCostMicros) : "—"}</strong>
                    <small>precio total ÷ unidades</small>
                  </div>
                ) : (
                  <div>
                    <span>Precio total de la línea</span>
                    <strong>{enteredLineTotalCents > 0 ? formatMoney(enteredLineTotalCents) : "—"}</strong>
                    <small>cantidad × costo unitario</small>
                  </div>
                )}
                <div>
                  <span>Costo neto (sin IGV)</span>
                  <strong>{entered.netUnitMicros > 0 ? formatCost(entered.netUnitMicros) : "—"}</strong>
                  <small>el que va al inventario</small>
                </div>
                <div>
                  <span>Precio de venta actual</span>
                  <strong>{selectedUnit ? formatMoney(selectedUnit.priceCents) : "—"}</strong>
                  <small>{selectedUnit?.name ?? ""}</small>
                </div>
                <div>
                  <span>Utilidad por unidad</span>
                  <strong className={entered.marginBps !== null && enteredUnitCostMicros > 0 ? (entered.utilityUnitCents < 0 ? "text-rose" : "text-green") : undefined}>
                    {enteredUnitCostMicros > 0 && selectedUnit ? formatMoney(Math.round(entered.utilityUnitCents)) : "—"}
                  </strong>
                  <small>
                    {enteredUnitCostMicros > 0 && selectedUnit ? (
                      <span className={`margin-pill ${marginClass(entered.marginBps)}`}>{formatPercent(entered.marginBps)}</span>
                    ) : "venta neta − costo neto"}
                  </small>
                </div>
                <div>
                  <span>Utilidad de la línea</span>
                  <strong className={enteredUtilityClass(entered)}>
                    {enteredUnitCostMicros > 0 && qtyMilli > 0 ? formatMoney(entered.utilityTotalCents) : "—"}
                  </strong>
                  <small>si se vende todo</small>
                </div>
                <div>
                  <span>Stock que suma</span>
                  <strong>{baseUnitsReceivedMilli > 0 ? `${formatQty(baseUnitsReceivedMilli)} ${selected.unit.toLowerCase()}` : "—"}</strong>
                  <small>
                    {selectedUnit && selectedUnit.factorMilli > 1000
                      ? `1 ${selectedUnit.name} = ${formatQty(selectedUnit.factorMilli)} und. base`
                      : "unidades base"}
                  </small>
                </div>
              </div>

              <div className="purchase-sale-price-box">
                <div className="form-grid">
                  <label className="field"><span>Margen deseado (%)</span>
                    <input type="text" inputMode="decimal" value={marginInput} onChange={(e) => setMarginInput(e.target.value)} placeholder="30" />
                  </label>
                  <label className="field"><span>Precio de venta sugerido (S/)</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={salePriceInput}
                      onChange={(e) => { setSalePriceInput(e.target.value); setSalePriceTouched(true); }}
                      placeholder={suggestedSalePriceCents > 0 ? centsToInput(suggestedSalePriceCents) : "0.00"}
                    />
                  </label>
                </div>
                <label className="check-field">
                  <input
                    type="checkbox"
                    checked={updateSalePrice}
                    onChange={(e) => setUpdateSalePrice(e.target.checked)}
                    id="purchase-update-sale-price"
                  />
                  <span>
                    Actualizar el precio de venta a <strong>{salePriceInput ? formatMoney(parseMoneyToCents(salePriceInput)) : "el sugerido"}</strong> al registrar la compra
                    {suggestedSalePriceCents > 0 ? ` (sugerido: ${formatMoney(suggestedSalePriceCents)} para ${formatPercent(Math.round(desiredMarginPct * 100))} de margen)` : ""}
                  </span>
                </label>
                <p className="field-hint">
                  Ej.: factura «Coca Cola 500 ml — 24 unidades — S/ 48.00»: unidades 24 y precio total 48.00 dan un costo unitario de S/ 2.0000.
                  El costo se ingresa con IGV si el documento lo incluye; al inventario va neto (sin IGV) y se promedia con el stock actual.
                </p>
              </div>

              <div className="purchase-pick-actions">
                <button type="button" className="primary-button" onClick={addLine}><Plus size={16} /> Agregar línea</button>
                <button type="button" className="ghost-button" onClick={resetEntryForm}>Cancelar</button>
              </div>
            </div>
          ) : null}
        </section>
      </div>

      <section className="card">
        <div className="card-header">
          <div><h2>Detalle de la compra</h2><p>{lines.length} líneas</p></div>
          <ShoppingCart size={19} className="card-icon" />
        </div>
        {lines.length === 0 ? (
          <div className="empty-state compact"><PackageSearch size={28} /><strong>Sin líneas todavía</strong><p>Agrega los productos recibidos para registrar la compra.</p></div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table purchase-lines-table">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th className="align-right">Cantidad</th>
                    <th className="align-right">Costo unit.</th>
                    <th className="align-right">Precio total</th>
                    <th className="align-right">Precio venta</th>
                    <th className="align-right">Utilidad unit.</th>
                    <th className="align-right">Margen</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line) => {
                    const lineEco = economics(line.unitCostMicros, line.salePriceCents, line.taxRateBps, line.qtyMilli);
                    return (
                      <tr key={line.key}>
                        <td>
                          <strong>{line.label}</strong>
                          {line.expiresAt ? (
                            <small className="block-muted">Vence: {line.expiresAt}</small>
                          ) : null}
                          {line.newSalePriceCents ? (
                            <small className="block-muted">Actualiza precio de venta a {formatMoney(line.newSalePriceCents)}</small>
                          ) : null}
                        </td>
                        <td className="align-right">{formatQty(line.qtyMilli)}</td>
                        <td className="align-right">{formatCost(line.unitCostMicros)}</td>
                        <td className="align-right strong-cell">{formatMoney(lineEco.totalCents)}</td>
                        <td className="align-right">{formatMoney(line.salePriceCents)}</td>
                        <td className={`align-right strong-cell ${lineEco.utilityUnitCents < 0 ? "text-rose" : "text-green"}`}>
                          {formatMoney(Math.round(lineEco.utilityUnitCents))}
                          <small className="block-muted">total {formatMoney(lineEco.utilityTotalCents)}</small>
                        </td>
                        <td className="align-right">
                          <span className={`margin-pill ${marginClass(lineEco.marginBps)}`}>{formatPercent(lineEco.marginBps)}</span>
                        </td>
                        <td className="align-right">
                          <button type="button" className="ghost-button danger" title="Quitar línea" onClick={() => setLines((c) => c.filter((l) => l.key !== line.key))}><Trash2 size={15} /></button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="purchase-total-bar">
              <div><span>Subtotal neto</span><strong>{formatMoney(totals.subtotalCents)}</strong></div>
              <div><span>IGV aprox.</span><strong>{formatMoney(totals.taxCents)}</strong></div>
              {invoiceScan?.totalCents !== null && invoiceScan?.totalCents !== undefined ? (
                <div>
                  <span>Total factura (QR)</span>
                  <strong>{formatMoney(invoiceScan.totalCents)}</strong>
                  {lines.length > 0 ? (
                    totals.totalCents === invoiceScan.totalCents ? (
                      <small className="text-green">Coincide con las líneas</small>
                    ) : (
                      <small className="text-rose">
                        Difiere en {formatMoney(Math.abs(totals.totalCents - invoiceScan.totalCents))}
                      </small>
                    )
                  ) : null}
                </div>
              ) : null}
              <div className="purchase-grand"><span>Total</span><strong>{formatMoney(totals.totalCents)}</strong></div>
              <button type="button" className="primary-button" disabled={busy || lines.length === 0} onClick={() => void handleReceive()}>
                {busy ? "Registrando…" : "Registrar recepción"}
              </button>
            </div>
          </>
        )}
      </section>

      <section className="table-card">
        <div className="card-header"><div><h2>Historial de compras</h2><p>Recepciones y saldo por pagar al proveedor.</p></div></div>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>N.º</th><th>Documento</th><th>Proveedor</th><th>Fecha</th><th className="align-right">Ítems</th><th className="align-right">Total</th><th className="align-right">Saldo</th><th /></tr></thead>
            <tbody>
              {history.map((row) => (
                <tr key={row.id}>
                  <td className="mono"><strong>{row.number}</strong></td>
                  <td>{row.docType}{row.documentNumber ? ` ${row.documentNumber}` : ""}</td>
                  <td>{row.supplierName ?? "—"}</td>
                  <td>{formatDate(row.receivedAt)}</td>
                  <td className="align-right">{row.itemCount}</td>
                  <td className="align-right strong-cell">{formatMoney(row.totalCents)}</td>
                  <td className={`align-right ${row.balanceCents > 0 ? "text-rose" : "text-green"}`}>{formatMoney(row.balanceCents)}</td>
                  <td className="align-right"><button type="button" className="ghost-button tiny" onClick={() => openDetail(row.id)}>Ver</button></td>
                </tr>
              ))}
              {!loading && history.length === 0 ? (
                <tr><td colSpan={8}><div className="empty-state compact"><ShoppingCart size={28} /><strong>Aún no hay compras</strong><p>Registra la primera recepción para sumar stock.</p></div></td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      {showInvoiceScanner ? (
        <Suspense fallback={null}>
          <BarcodeScanner
            open={showInvoiceScanner}
            title="Escanear factura (QR SUNAT)"
            onClose={() => setShowInvoiceScanner(false)}
            onDetected={(code) => {
              setShowInvoiceScanner(false);
              applyInvoiceQr(code);
            }}
            footer={
              <p className="field-hint">
                Apunta al código QR impreso en la factura (o usa el botón de foto para elegir una imagen del QR).
                Se llenan el tipo y número de documento, el RUC del proveedor y el total para contrastarlo con las líneas.
              </p>
            }
          />
        </Suspense>
      ) : null}

      {showScanner ? (
        <Suspense fallback={null}>
          <BarcodeScanner
            open={showScanner}
            title="Escanear producto para la compra"
            onClose={() => setShowScanner(false)}
            onDetected={async (code) => {
              const product = await findPosProductByBarcode(code).catch(() => null);
              setShowScanner(false);
              if (product) {
                pickProduct(product);
                setNotice(`Producto escaneado: «${product.name}». Ingresa las unidades totales y el precio total de la factura.`);
              } else {
                setQuery(code);
                setError(`Código «${code}» no encontrado en el catálogo. Puedes crearlo primero en Productos y luego registrar la compra.`);
              }
            }}
          />
        </Suspense>
      ) : null}

      {ocrReview ? (
        <div className="modal-backdrop" role="presentation">
          <div className="modal ocr-modal" role="dialog" aria-modal="true" aria-label="Revisar líneas leídas de la foto">
            <button type="button" className="modal-close" onClick={() => setOcrReview(null)} aria-label="Cerrar revisión"><X size={18} /></button>
            <h2><FileText size={18} /> Revisar líneas de la foto</h2>
            <p className="modal-subtitle">
              El OCR es una propuesta: confirma el producto, la presentación, las unidades totales y el precio total de cada línea antes de agregarla.
            </p>
            <div className="ocr-candidate-list">
              {ocrReview.map((candidate) => (
                <div className={`ocr-candidate${candidate.product ? "" : " no-match"}`} key={candidate.id}>
                  <label className="ocr-include">
                    <input
                      type="checkbox"
                      checked={candidate.include}
                      disabled={!candidate.product || candidate.searching}
                      onChange={(e) =>
                        setOcrReview((current) =>
                          current ? current.map((entry) => (entry.id === candidate.id ? { ...entry, include: e.target.checked } : entry)) : current,
                        )
                      }
                      aria-label={`Incluir ${candidate.raw}`}
                    />
                  </label>
                  <div className="ocr-candidate-copy">
                    <strong>
                      {candidate.searching
                        ? "Buscando en el catálogo…"
                        : candidate.product
                          ? candidate.product.name
                          : "Sin coincidencia en el catálogo"}
                    </strong>
                    <small className="mono">{candidate.raw}</small>
                    {candidate.product && candidate.product.units.length > 1 ? (
                      <select
                        value={candidate.unitId}
                        onChange={(e) =>
                          setOcrReview((current) =>
                            current ? current.map((entry) => (entry.id === candidate.id ? { ...entry, unitId: e.target.value } : entry)) : current,
                          )
                        }
                        aria-label="Presentación"
                      >
                        {candidate.product.units.map((unit) => (
                          <option key={unit.id} value={unit.id}>
                            {unit.name} · {formatMoney(unit.priceCents)}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                  <label className="field ocr-qty">
                    <span>Unidades</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={candidate.qty}
                      onChange={(e) =>
                        setOcrReview((current) =>
                          current ? current.map((entry) => (entry.id === candidate.id ? { ...entry, qty: e.target.value } : entry)) : current,
                        )
                      }
                    />
                  </label>
                  <label className="field ocr-total">
                    <span>Precio total (S/)</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={candidate.total}
                      placeholder="0.00"
                      onChange={(e) =>
                        setOcrReview((current) =>
                          current ? current.map((entry) => (entry.id === candidate.id ? { ...entry, total: e.target.value } : entry)) : current,
                        )
                      }
                    />
                  </label>
                </div>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" className="primary-button" onClick={applyOcrReview}>
                <Plus size={16} /> Agregar líneas revisadas
              </button>
              <button type="button" className="secondary-button" onClick={() => setOcrReview(null)}>
                Descartar
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {detail ? (
        <div className="modal-backdrop" role="presentation">
          <div className="modal sale-detail-modal" role="dialog" aria-modal="true" aria-label="Detalle de compra">
            <button type="button" className="modal-close" onClick={() => setDetail(null)} aria-label="Cerrar"><X size={18} /></button>
            <div className="sale-detail-head">
              <div>
                <span className="badge badge-teal">{detail.docType}</span>
                <h2>{detail.number}</h2>
                <p>{formatDate(detail.receivedAt)}{detail.supplierName ? ` · ${detail.supplierName}` : ""}{detail.documentNumber ? ` · ${detail.documentNumber}` : ""}</p>
              </div>
              <span className={`badge ${detail.balanceCents <= 0 ? "badge-teal" : "badge-red"}`}>{detail.balanceCents <= 0 ? "Pagada" : "Por pagar"}</span>
            </div>
            <div className="sale-detail-items">
              {detail.items.map((item, index) => (
                <div className="sale-detail-line" key={`${item.description}-${index}`}>
                  <div className="sale-detail-line-copy">
                    <strong>{item.description}</strong>
                    <span>{formatQty(item.qtyMilli)} × costo {formatCost(item.unitCostMicros)}</span>
                  </div>
                  <strong>{formatMoney(Math.round(item.totalCostMicros / 10_000))}</strong>
                </div>
              ))}
            </div>
            <div className="sale-detail-totals">
              <div><span>Subtotal neto</span><strong>{formatMoney(detail.subtotalCents)}</strong></div>
              <div><span>IGV</span><strong>{formatMoney(detail.taxCents)}</strong></div>
              <div><span>Pagado</span><strong>{formatMoney(detail.paidCents)}</strong></div>
              <div className="sale-detail-total"><span>Saldo</span><strong>{formatMoney(detail.balanceCents)}</strong></div>
            </div>
            {detail.balanceCents > 0 ? (
              <div className="purchase-pay-form">
                <label className="field"><span>Monto del pago (S/)</span>
                  <div className="money-input"><span>S/</span><input type="text" inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} /></div>
                </label>
                <label className="field"><span>Medio</span>
                  <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                    <option value="EFECTIVO">Efectivo</option>
                    <option value="YAPE">Yape</option>
                    <option value="PLIN">Plin</option>
                    <option value="TARJETA">Tarjeta</option>
                    <option value="TRANSFERENCIA">Transferencia</option>
                  </select>
                </label>
                <button type="button" className="primary-button" disabled={busy} onClick={() => void handlePayment()}>Registrar pago</button>
              </div>
            ) : (
              <p className="field-hint">Esta compra está totalmente pagada.</p>
            )}
            <div className="modal-actions">
              <button type="button" className="secondary-button" onClick={() => setDetail(null)}>Cerrar</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function enteredUtilityClass(eco: ReturnType<typeof economics>): string | undefined {
  if (eco.utilityUnitCents < 0) return "text-rose";
  if (eco.utilityUnitCents > 0) return "text-green";
  return undefined;
}
