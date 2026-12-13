import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  PackageSearch,
  Plus,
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
import type { PosProduct, PurchaseDetail, PurchaseRow, SupplierRow } from "../types";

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
    lineSeq += 1;
    setError(null);
    setLines((current) => [
      ...current,
      {
        key: `line-${lineSeq}`,
        productUnitId: unit.id,
        label: unit.factorMilli > 1000 ? `${selected.name} (${unit.name})` : selected.name,
        qtyMilli,
        unitCostMicros: enteredUnitCostMicros,
        salePriceCents: intendedSalePriceCents ?? unit.priceCents,
        newSalePriceCents: intendedSalePriceCents,
        taxRateBps: selected.taxRateBps,
        expiresAt: expiryInput,
      },
    ]);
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
        <button type="button" className="secondary-button" onClick={loadHistory} disabled={loading}>
          <RefreshCw size={16} className={loading ? "spin" : ""} /> Actualizar
        </button>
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
        </section>

        <section className="card">
          <div className="card-header">
            <div><h2>Agregar productos</h2><p>Busca por nombre, SKU, con la cámara o leyendo el código de barras.</p></div>
          </div>
          <div className="search-box">
            <Search size={18} />
            <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setSelected(null); }} placeholder="Buscar producto o escanear…" aria-label="Buscar producto para compra" />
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
                <input type="text" inputMode="decimal" value={qtyInput} onChange={(e) => setQtyInput(e.target.value)} placeholder="24" />
              </label>
              {entryMode === "total" ? (
                <label className="field">
                  <span>Precio total de la línea en la factura (S/)</span>
                  <input type="text" inputMode="decimal" value={totalInput} onChange={(e) => setTotalInput(e.target.value)} placeholder="48.00" autoFocus />
                </label>
              ) : (
                <label className="field">
                  <span>Costo unitario (S/)</span>
                  <input type="text" inputMode="decimal" value={costInput} onChange={(e) => setCostInput(e.target.value)} placeholder="0.0000" autoFocus />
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
