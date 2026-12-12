import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, BarChart3, CircleDollarSign, Download, PackageSearch, RefreshCw, Scale, Search, TrendingUp, Wallet } from "lucide-react";
import { getReports, listKardex } from "../api";
import { formatCost, formatDate, formatInt, formatMoney, formatQty } from "../format";
import type { KardexRow, ReportsData } from "../types";

const METHOD_LABELS: Record<string, string> = {
  EFECTIVO: "Efectivo", YAPE: "Yape", PLIN: "Plin", TARJETA: "Tarjeta",
  TRANSFERENCIA: "Transferencia", FIADO: "Fiado",
};

export function Reports() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<ReportsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [kardexQuery, setKardexQuery] = useState("");
  const [kardex, setKardex] = useState<KardexRow[]>([]);
  const [kardexLoading, setKardexLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    getReports(days)
      .then(setData)
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setLoading(false));
  }, [days]);

  useEffect(() => {
    load();
  }, [load]);

  const loadKardex = useCallback((query: string) => {
    setKardexLoading(true);
    listKardex(query, 80)
      .then(setKardex)
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setKardexLoading(false));
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => loadKardex(kardexQuery.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [kardexQuery, loadKardex]);

  const maxDayTotal = useMemo(
    () => Math.max(1, ...(data?.salesByDay.map((d) => d.totalCents) ?? [1])),
    [data],
  );
  const maxHourTotal = useMemo(
    () => Math.max(1, ...(data?.byHour.map((h) => h.totalCents) ?? [1])),
    [data],
  );

  function exportCsv() {
    if (!data) return;
    const lines: string[] = [
      "Reporte Fabamarket",
      `Periodo (dias),${data.days}`,
      "",
      "Ventas por dia",
      "fecha,operaciones,total",
      ...data.salesByDay.map((d) => `${d.date},${d.count},${(d.totalCents / 100).toFixed(2)}`),
      "",
      "Top productos",
      "producto,sku,cantidad_base,ingreso,margen",
      ...data.topProducts.map((p) => `"${p.name.replace(/"/g, '""')}",${p.sku},${(p.qtyMilli / 1000).toFixed(3)},${(p.revenueCents / 100).toFixed(2)},${(p.marginCents / 100).toFixed(2)}`),
      "",
      "Medios de pago",
      "medio,operaciones,monto",
      ...data.byPayment.map((p) => `${METHOD_LABELS[p.method] ?? p.method},${p.count},${(p.amountCents / 100).toFixed(2)}`),
      "",
      "Stock bajo",
      "producto,sku,stock,minimo,unidad",
      ...data.lowStock.map((p) => `"${p.name.replace(/"/g, '""')}",${p.sku},${(p.stockMilli / 1000).toFixed(3)},${(p.minStockMilli / 1000).toFixed(3)},${p.unit}`),
      "",
      "Ventas por cajero",
      "cajero,operaciones,total",
      ...data.byCashier.map((c) => `"${c.name.replace(/"/g, '""')}",${c.count},${(c.totalCents / 100).toFixed(2)}`),
      "",
      "Ventas por hora",
      "hora,operaciones,total",
      ...data.byHour.map((h) => `${String(h.hour).padStart(2, "0")}:00,${h.count},${(h.totalCents / 100).toFixed(2)}`),
      "",
      "Proximos a vencer",
      "producto,sku,vence,dias,stock",
      ...data.expiring.map((p) => `"${p.name.replace(/"/g, '""')}",${p.sku},${p.expiresAt},${p.daysLeft},${(p.stockMilli / 1000).toFixed(3)}`),
      "",
      "Sin rotacion (+45 dias)",
      "producto,sku,stock,valor,ultimo_movimiento",
      ...data.deadStock.map((p) => `"${p.name.replace(/"/g, '""')}",${p.sku},${(p.stockMilli / 1000).toFixed(3)},${(p.valueCents / 100).toFixed(2)},${p.lastMovementAt ?? ""}`),
    ];
    const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `fabamarket-reporte-${data.days}d.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="page-stack">
      <section className="toolbar-card">
        <div>
          <h2 className="section-title"><BarChart3 size={19} /> Reportes del negocio</h2>
          <p className="section-subtitle">Ventas, margen estimado, inventario valorizado y cuentas por cobrar/pagar.</p>
        </div>
        <div className="toolbar-actions">
          <div className="doc-toggle" role="group" aria-label="Período">
            {[7, 30, 90].map((value) => (
              <button key={value} type="button" className={days === value ? "active" : ""} onClick={() => setDays(value)}>
                {value} días
              </button>
            ))}
          </div>
          <button type="button" className="secondary-button" onClick={load} disabled={loading}>
            <RefreshCw size={16} className={loading ? "spin" : ""} /> Actualizar
          </button>
          <button type="button" className="primary-button" onClick={exportCsv} disabled={!data}>
            <Download size={16} /> Exportar CSV
          </button>
        </div>
      </section>

      {error ? <div className="inline-alert"><AlertTriangle size={16} /><span>{error}</span></div> : null}

      {data ? (
        <>
          <div className="stats-grid">
            <ReportStat icon={CircleDollarSign} label={`Ventas (${days} días)`} value={formatMoney(data.salesTotalCents)} hint={`${formatInt(data.salesCount)} operaciones`} tone="teal" />
            <ReportStat icon={TrendingUp} label="Margen bruto estimado" value={formatMoney(data.marginCents)} hint="Sobre costo de inventario" tone="blue" />
            <ReportStat icon={Wallet} label="Ticket promedio" value={formatMoney(data.avgTicketCents)} hint={`IGV cobrado ${formatMoney(data.taxCents)}`} tone="amber" />
            <ReportStat icon={Scale} label="Inventario valorizado" value={formatMoney(data.inventoryValueCents)} hint="A costo promedio" tone="rose" />
          </div>

          <div className="reports-grid">
            <section className="card">
              <div className="card-header"><div><h2>Ventas por día</h2><p>Operaciones completadas por fecha.</p></div></div>
              <div className="day-bars">
                {data.salesByDay.map((day) => (
                  <div className="day-bar-row" key={day.date} title={`${day.date}: ${formatMoney(day.totalCents)} (${day.count})`}>
                    <span className="day-bar-date">{day.date.slice(5)}</span>
                    <div className="day-bar-track">
                      <div className="day-bar-fill" style={{ width: `${Math.max(day.totalCents > 0 ? 2 : 0, (day.totalCents / maxDayTotal) * 100)}%` }} />
                    </div>
                    <strong className="day-bar-value">{formatMoney(day.totalCents)}</strong>
                  </div>
                ))}
              </div>
              <div className="cash-summary">
                <div className="cash-summary-row"><span>Compras recibidas en el período</span><strong>{formatMoney(data.purchasesTotalCents)}</strong></div>
                <div className="cash-summary-row"><span>Por cobrar (fiado)</span><strong>{formatMoney(data.receivablesCents)}</strong></div>
                <div className="cash-summary-row"><span>Por pagar (proveedores)</span><strong>{formatMoney(data.payablesCents)}</strong></div>
              </div>
            </section>

            <section className="card">
              <div className="card-header"><div><h2>Por medio de pago</h2><p>En el período elegido.</p></div></div>
              <div className="movement-list">
                {data.byPayment.length === 0 ? <p className="cash-empty">Sin ventas en el período.</p> : data.byPayment.map((payment) => (
                  <div className="movement-row" key={payment.method}>
                    <div className="movement-copy">
                      <strong>{METHOD_LABELS[payment.method] ?? payment.method}</strong>
                      <span>{payment.count} operaciones</span>
                    </div>
                    <strong>{formatMoney(payment.amountCents)}</strong>
                  </div>
                ))}
              </div>
              <h3 className="subsection-title">Productos más vendidos</h3>
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>Producto</th><th className="align-right">Ingreso</th><th className="align-right">Margen</th></tr></thead>
                  <tbody>
                    {data.topProducts.map((product) => (
                      <tr key={product.sku + product.name}>
                        <td><div className="product-cell"><strong>{product.name}</strong><span>{product.sku} · {formatQty(product.qtyMilli)} uds.</span></div></td>
                        <td className="align-right strong-cell">{formatMoney(product.revenueCents)}</td>
                        <td className={`align-right ${product.marginCents < 0 ? "text-rose" : "text-green"}`}>{formatMoney(product.marginCents)}</td>
                      </tr>
                    ))}
                    {data.topProducts.length === 0 ? <tr><td colSpan={3}><p className="cash-empty">Aún no hay ventas registradas.</p></td></tr> : null}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          <div className="reports-grid">
            <section className="card">
              <div className="card-header"><div><h2>Rendimiento por cajero</h2><p>Ventas completadas en el período.</p></div></div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>Cajero</th><th className="align-right">Operaciones</th><th className="align-right">Total</th></tr></thead>
                  <tbody>
                    {data.byCashier.map((row) => (
                      <tr key={row.userId || row.name}>
                        <td><strong>{row.name}</strong></td>
                        <td className="align-right">{row.count}</td>
                        <td className="align-right strong-cell">{formatMoney(row.totalCents)}</td>
                      </tr>
                    ))}
                    {data.byCashier.length === 0 ? <tr><td colSpan={3}><p className="cash-empty">Sin ventas en el período.</p></td></tr> : null}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="card">
              <div className="card-header"><div><h2>Hora pico</h2><p>Ventas por hora del día en el período.</p></div></div>
              <div className="day-bars">
                {data.byHour.map((row) => (
                  <div className="day-bar-row" key={row.hour} title={`${String(row.hour).padStart(2, "0")}:00 — ${formatMoney(row.totalCents)} (${row.count} ops.)`}>
                    <span className="day-bar-date">{String(row.hour).padStart(2, "0")}:00</span>
                    <div className="day-bar-track">
                      <div className="day-bar-fill" style={{ width: `${Math.max(row.totalCents > 0 ? 2 : 0, (row.totalCents / maxHourTotal) * 100)}%` }} />
                    </div>
                    <strong className="day-bar-value">{formatMoney(row.totalCents)}</strong>
                  </div>
                ))}
                {data.byHour.length === 0 ? <p className="cash-empty">Sin ventas en el período.</p> : null}
              </div>
            </section>
          </div>

          <div className="reports-grid">
            <section className="table-card">
              <div className="card-header with-padding">
                <div><h2>Próximos a vencer</h2><p>Vencidos y próximos 30 días (con stock).</p></div>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>Producto</th><th>Vence</th><th className="align-right">Días</th><th className="align-right">Stock</th></tr></thead>
                  <tbody>
                    {data.expiring.map((row) => (
                      <tr key={row.productId}>
                        <td><div className="product-cell"><strong>{row.name}</strong><span className="mono">{row.sku}</span></div></td>
                        <td className={row.daysLeft < 0 ? "text-rose" : ""}>{row.expiresAt}</td>
                        <td className={`align-right ${row.daysLeft < 0 ? "text-rose" : row.daysLeft <= 7 ? "text-rose" : ""}`}>
                          {row.daysLeft < 0 ? `VENCIDO hace ${-row.daysLeft}d` : `${row.daysLeft}d`}
                        </td>
                        <td className="align-right strong-cell">{formatQty(row.stockMilli)} {row.unit.toLowerCase()}</td>
                      </tr>
                    ))}
                    {data.expiring.length === 0 ? <tr><td colSpan={4}><p className="cash-empty">Nada por vencer en los próximos 30 días.</p></td></tr> : null}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="table-card">
              <div className="card-header with-padding">
                <div><h2>Sin rotación (+45 días)</h2><p>Capital dormido: stock sin movimiento.</p></div>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>Producto</th><th className="align-right">Stock</th><th className="align-right">Valor</th><th>Último movimiento</th></tr></thead>
                  <tbody>
                    {data.deadStock.map((row) => (
                      <tr key={row.productId}>
                        <td><div className="product-cell"><strong>{row.name}</strong><span className="mono">{row.sku}</span></div></td>
                        <td className="align-right">{formatQty(row.stockMilli)}</td>
                        <td className="align-right strong-cell">{formatMoney(row.valueCents)}</td>
                        <td className="muted-cell">{row.lastMovementAt ? formatDate(row.lastMovementAt) : "Sin movimientos"}</td>
                      </tr>
                    ))}
                    {data.deadStock.length === 0 ? <tr><td colSpan={4}><p className="cash-empty">Todo el stock rotó en los últimos 45 días.</p></td></tr> : null}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          <section className="table-card">
            <div className="card-header"><div><h2>Stock bajo o agotado</h2><p>Productos a reponer según stock mínimo y conteo físico.</p></div><PackageSearch size={19} className="card-icon" /></div>
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>Producto</th><th>Código</th><th className="align-right">Stock</th><th className="align-right">Mínimo</th></tr></thead>
                <tbody>
                  {data.lowStock.map((product) => (
                    <tr key={product.productId}>
                      <td><strong>{product.name}</strong></td>
                      <td className="mono">{product.sku}</td>
                      <td className={`align-right strong-cell ${product.stockMilli <= 0 ? "text-rose" : ""}`}>{formatQty(product.stockMilli)} {product.unit.toLowerCase()}</td>
                      <td className="align-right muted-cell">{formatQty(product.minStockMilli)}</td>
                    </tr>
                  ))}
                  {data.lowStock.length === 0 ? <tr><td colSpan={4}><p className="cash-empty">Todo el inventario supera su stock mínimo.</p></td></tr> : null}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}

      <section className="table-card">
        <div className="card-header">
          <div><h2>Kardex (movimientos de inventario)</h2><p>Ventas, compras, anulaciones y ajustes de conteo.</p></div>
        </div>
        <div className="search-box">
          <Search size={18} />
          <input type="search" value={kardexQuery} onChange={(e) => setKardexQuery(e.target.value)} placeholder="Filtrar por producto o SKU (vacío = todo)…" aria-label="Filtrar kardex" />
          <span className="result-count">{kardexLoading ? "Buscando…" : `${kardex.length} movimientos`}</span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Fecha</th><th>Producto</th><th>Movimiento</th><th className="align-right">Cantidad</th><th className="align-right">Costo unit.</th><th>Referencia</th></tr></thead>
            <tbody>
              {kardex.map((row) => (
                <tr key={row.id}>
                  <td>{formatDate(row.createdAt)}</td>
                  <td><strong>{row.productName}</strong>{row.notes ? <small className="block-muted">{row.notes}</small> : null}</td>
                  <td><span className="status-pill">{movementLabel(row.movementType)}</span></td>
                  <td className={`align-right strong-cell ${row.qtyMilli < 0 ? "text-rose" : "text-green"}`}>{row.qtyMilli > 0 ? "+" : ""}{formatQty(row.qtyMilli)}</td>
                  <td className="align-right muted-cell">{formatCost(row.unitCostMicros)}</td>
                  <td className="mono muted-cell">{row.referenceType ?? "—"}{row.referenceId ? ` · ${row.referenceId.slice(0, 8)}…` : ""}</td>
                </tr>
              ))}
              {!kardexLoading && kardex.length === 0 ? <tr><td colSpan={6}><p className="cash-empty">Sin movimientos para este filtro.</p></td></tr> : null}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function movementLabel(type: string) {
  switch (type) {
    case "SALE": return "Venta";
    case "SALE_CANCEL": return "Anulación";
    case "PURCHASE": return "Compra";
    case "ADJUSTMENT": return "Ajuste";
    case "IMPORT": return "Importación";
    default: return type;
  }
}

function ReportStat({ icon: Icon, label, value, hint, tone }: { icon: typeof Wallet; label: string; value: string; hint: string; tone: string }) {
  return (
    <article className={`stat-card tone-${tone}`}>
      <div className="stat-icon"><Icon size={20} /></div>
      <div><span>{label}</span><strong>{value}</strong><small>{hint}</small></div>
    </article>
  );
}
