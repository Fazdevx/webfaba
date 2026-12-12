import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  PackageSearch,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from "lucide-react";
import {
  addPurchasePayment,
  createPurchase,
  getPurchaseDetail,
  listPurchases,
  listSuppliers,
  searchPosProducts,
} from "../api";
import { centsToInput, formatCost, formatDate, formatMoney, formatQty, parseMoneyToCents } from "../format";
import type { PosProduct, PurchaseDetail, PurchaseRow, SupplierRow } from "../types";

type DraftLine = {
  key: string;
  productUnitId: string;
  label: string;
  qty: string;
  unitCost: string; // soles, con IGV si el documento lo trae
  taxRateBps: number;
  expiresAt: string;
};

let lineSeq = 0;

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
  const [qtyInput, setQtyInput] = useState("1");
  const [costInput, setCostInput] = useState("");
  const [expiryInput, setExpiryInput] = useState("");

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
      const qty = Number(line.qty.replace(",", ".")) || 0;
      const unitCents = parseMoneyToCents(line.unitCost);
      const gross = Math.round(qty * unitCents);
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
  const enteredCostCents = parseMoneyToCents(costInput);
  const enteredNetMicros =
    enteredCostCents > 0 && selected
      ? Math.round(((enteredCostCents * 10_000) * 10_000) / (10_000 + selected.taxRateBps))
      : 0;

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

  function pickProduct(product: PosProduct) {
    setSelected(product);
    const base = product.units.find((u) => u.isDefault) ?? product.units[0];
    setSelectedUnitId(base?.id ?? "");
    setExpiryInput(product.expiresAt ?? "");
    setQuery(product.name);
    setResults([]);
  }

  function addLine() {
    if (!selected || !selectedUnitId) {
      setError("Busca y elige un producto de la lista.");
      return;
    }
    const unit = selected.units.find((u) => u.id === selectedUnitId);
    if (!unit) return;
    const qty = Number(qtyInput.replace(",", ".")) || 0;
    if (qty <= 0) {
      setError("La cantidad debe ser mayor que cero.");
      return;
    }
    const costCents = parseMoneyToCents(costInput);
    if (costCents <= 0) {
      setError("Ingresa el costo unitario de la presentación.");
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
        qty: qtyInput,
        unitCost: centsToInput(costCents),
        taxRateBps: selected.taxRateBps,
        expiresAt: expiryInput,
      },
    ]);
    setSelected(null);
    setQuery("");
    setQtyInput("1");
    setCostInput("");
    setExpiryInput("");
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
          qtyMilli: Math.round((Number(line.qty.replace(",", ".")) || 0) * 1000),
          unitCostMicros: parseMoneyToCents(line.unitCost) * 10_000,
          expiresAt: line.expiresAt.trim() || null,
        })),
      });
      setNotice(`Compra ${created.number} registrada: stock y costo promedio actualizados.`);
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

  return (
    <div className="page-stack">
      <section className="toolbar-card">
        <div>
          <h2 className="section-title"><ShoppingCart size={19} /> Nueva compra</h2>
          <p className="section-subtitle">Recepción de mercadería: suma stock, actualiza el costo promedio y deja la cuenta por pagar.</p>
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
            <div><h2>Agregar productos</h2><p>Busca por nombre, SKU o código de barras.</p></div>
          </div>
          <div className="search-box">
            <Search size={18} />
            <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setSelected(null); }} placeholder="Buscar producto…" aria-label="Buscar producto para compra" />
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
                <select value={selectedUnitId} onChange={(e) => setSelectedUnitId(e.target.value)}>
                  {selected.units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name} · venta {formatMoney(unit.priceCents)} · costo {formatCost(unit.costMicros)}
                    </option>
                  ))}
                </select>
              </label>
              {selectedUnit ? (
                <div className="purchase-current-prices">
                  <div><span>Precio de venta actual</span><strong>{formatMoney(selectedUnit.priceCents)}</strong></div>
                  <div><span>Costo actual ({selectedUnit.name})</span><strong>{formatCost(selectedUnit.costMicros)}</strong></div>
                  {enteredNetMicros > 0 ? (
                    <div><span>Costo neto tras esta compra</span><strong>{formatCost(enteredNetMicros)}</strong></div>
                  ) : null}
                </div>
              ) : null}
              <label className="field"><span>Cantidad recibida</span>
                <input type="number" min="0.001" step="0.001" value={qtyInput} onChange={(e) => setQtyInput(e.target.value)} />
              </label>
              <label className="field"><span>Costo unitario (S/)</span>
                <input type="text" inputMode="decimal" value={costInput} onChange={(e) => setCostInput(e.target.value)} placeholder="0.00" />
              </label>
              <label className="field"><span>Vencimiento (opcional)</span>
                <input type="date" value={expiryInput} onChange={(e) => setExpiryInput(e.target.value)} />
              </label>
              <div className="purchase-pick-actions">
                <button type="button" className="primary-button" onClick={addLine}><Plus size={16} /> Agregar línea</button>
                <button type="button" className="ghost-button" onClick={() => { setSelected(null); setQuery(""); }}>Cancelar</button>
              </div>
              <p className="field-hint">El costo se ingresa con IGV si el documento lo incluye; el costo de inventario se guarda neto y se promedia con el stock actual.</p>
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
              <table className="data-table">
                <thead><tr><th>Producto</th><th className="align-right">Cantidad</th><th className="align-right">Costo unit.</th><th className="align-right">Subtotal</th><th /></tr></thead>
                <tbody>
                  {lines.map((line) => {
                    const qty = Number(line.qty.replace(",", ".")) || 0;
                    const unit = parseMoneyToCents(line.unitCost);
                    return (
                      <tr key={line.key}>
                        <td>
                          <strong>{line.label}</strong>
                          {line.expiresAt ? (
                            <small className="block-muted">Vence: {line.expiresAt}</small>
                          ) : null}
                        </td>
                        <td className="align-right">{formatQty(Math.round(qty * 1000))}</td>
                        <td className="align-right">{formatMoney(unit)}</td>
                        <td className="align-right strong-cell">{formatMoney(Math.round(qty * unit))}</td>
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
