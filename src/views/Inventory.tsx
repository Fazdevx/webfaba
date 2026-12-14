import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  CalendarDays,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  ClipboardList,
  Download,
  Minus,
  PackageSearch,
  Plus,
  RefreshCw,
  Scale,
  Search,
  Trash2,
} from "lucide-react";

const BarcodeScanner = lazy(() => import("../components/BarcodeScanner"));
import { StatCard } from "../components/StatCard";
import {
  adjustStock,
  exportDailyInventoryCsv,
  findPosProductByBarcode,
  generateDailyInventory,
  getDailyCountPlan,
  getDailyInventory,
  getInventorySummary,
  listDailyInventories,
  listInventory,
} from "../api";
import { formatCost, formatDate, formatInt, formatMoney, formatQty } from "../format";
import type {
  DailyCountPlan,
  DailyCountPlanProduct,
  DailyInventoryPage,
  DailyInventoryRow,
  InventoryPage,
  InventoryRow,
  InventorySummary,
  PosProduct,
} from "../types";

type ScanEntry = {
  product: PosProduct;
  countedMilli: number;
  scans: number;
  factorMilli: number;
};

const PAGE_SIZE = 40;
const DAILY_PAGE_SIZE = 50;

function todayLocal(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function signedQty(milli: number): string {
  if (milli === 0) return "0";
  return `${milli > 0 ? "+" : "−"}${formatQty(Math.abs(milli))}`;
}

export function Inventory() {
  const [summary, setSummary] = useState<InventorySummary | null>(null);
  const [page, setPage] = useState<InventoryPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [offset, setOffset] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);

  const [countProduct, setCountProduct] = useState<InventoryRow | null>(null);
  const [counted, setCounted] = useState("");
  const [countReason, setCountReason] = useState("");
  const [busy, setBusy] = useState(false);

  const [dailyDate, setDailyDate] = useState(todayLocal());
  const [snapshots, setSnapshots] = useState<DailyInventoryRow[]>([]);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [dailyDetail, setDailyDetail] = useState<DailyInventoryPage | null>(null);
  const [dailySearch, setDailySearch] = useState("");
  const [dailyDebounced, setDailyDebounced] = useState("");
  const [dailyOffset, setDailyOffset] = useState(0);
  const [needsRegenerate, setNeedsRegenerate] = useState(false);
  const [countPlan, setCountPlan] = useState<DailyCountPlan | null>(null);

  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanEntries, setScanEntries] = useState<ScanEntry[]>([]);
  const [scanError, setScanError] = useState<string | null>(null);
  const [applyingCounts, setApplyingCounts] = useState(false);
  const pendingCodesRef = useRef<Set<string>>(new Set());

  const loadSummaryAndList = useCallback(() => {
    setLoading(true);
    setError(null);
    Promise.all([
      getInventorySummary(),
      listInventory({ query: debouncedSearch, filter, limit: PAGE_SIZE, offset }),
      listDailyInventories(30),
    ])
      .then(([nextSummary, nextPage, rows]) => {
        setSummary(nextSummary);
        setPage(nextPage);
        setSnapshots(rows);
        setSelectedDate((current) => {
          if (current && rows.some((r) => r.date === current)) return current;
          return rows[0]?.date ?? null;
        });
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setLoading(false));
  }, [debouncedSearch, filter, offset]);

  useEffect(() => {
    loadSummaryAndList();
  }, [loadSummaryAndList, reloadToken]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setOffset(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDailyDebounced(dailySearch.trim());
      setDailyOffset(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [dailySearch]);

  useEffect(() => {
    let cancelled = false;
    getDailyCountPlan(dailyDate)
      .then((plan) => {
        if (!cancelled) setCountPlan(plan);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [dailyDate, reloadToken]);

  useEffect(() => {
    if (!selectedDate) {
      setDailyDetail(null);
      return;
    }
    let cancelled = false;
    getDailyInventory(selectedDate, dailyDebounced, DAILY_PAGE_SIZE, dailyOffset)
      .then((next) => {
        if (!cancelled) setDailyDetail(next);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setDailyDetail(null);
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDate, dailyDebounced, dailyOffset, reloadToken]);

  async function handleScanCode(code: string) {
    const clean = code.trim();
    if (!clean || pendingCodesRef.current.has(clean)) return;
    pendingCodesRef.current.add(clean);
    try {
      const product = await findPosProductByBarcode(clean);
      if (!product) {
        setScanError(`Código «${clean}» no encontrado en el catálogo.`);
        return;
      }
      const defaultUnit =
        product.units.find((unit) => unit.isDefault) ?? product.units[0];
      if (!defaultUnit) {
        setScanError(`«${product.name}» no tiene presentación configurada.`);
        return;
      }
      setScanError(null);
      setScanEntries((current) => {
        const existing = current.find((entry) => entry.product.id === product.id);
        if (existing) {
          return current.map((entry) =>
            entry.product.id === product.id
              ? {
                  ...entry,
                  countedMilli: entry.countedMilli + defaultUnit.factorMilli,
                  scans: entry.scans + 1,
                }
              : entry,
          );
        }
        return [
          ...current,
          {
            product,
            countedMilli: defaultUnit.factorMilli,
            scans: 1,
            factorMilli: defaultUnit.factorMilli,
          },
        ];
      });
    } catch (reason: unknown) {
      setScanError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pendingCodesRef.current.delete(clean);
    }
  }

  function adjustScanEntry(productId: string, deltaMilli: number) {
    setScanEntries((current) =>
      current.map((entry) =>
        entry.product.id === productId
          ? { ...entry, countedMilli: Math.max(0, entry.countedMilli + deltaMilli) }
          : entry,
      ),
    );
  }

  function removeScanEntry(productId: string) {
    setScanEntries((current) => current.filter((entry) => entry.product.id !== productId));
  }

  async function applyScanCounts() {
    setApplyingCounts(true);
    setScanError(null);
    let adjusted = 0;
    let skipped = 0;
    const failures: string[] = [];
    for (const entry of scanEntries) {
      if (entry.countedMilli === entry.product.stockMilli) {
        skipped += 1;
        continue;
      }
      try {
        await adjustStock(
          entry.product.id,
          entry.countedMilli,
          `Conteo con cámara ${todayLocal()}`,
        );
        adjusted += 1;
      } catch (reason: unknown) {
        failures.push(
          `${entry.product.name}: ${reason instanceof Error ? reason.message : String(reason)}`,
        );
      }
    }
    setApplyingCounts(false);
    if (failures.length > 0) {
      setScanError(failures.join(" · "));
      return;
    }
    setScannerOpen(false);
    setScanEntries([]);
    setNotice(
      `Conteo con cámara aplicado: ${adjusted} producto(s) ajustados, ${skipped} sin diferencia.`,
    );
    setReloadToken((value) => value + 1);
  }

  function shiftDailyDate(deltaDays: number) {
    const [year, month, day] = dailyDate.split("-").map(Number) as [number, number, number];
    const next = new Date(Date.UTC(year, month - 1, day) + deltaDays * 86_400_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    setDailyDate(`${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`);
    setNeedsRegenerate(false);
  }

  function startCountFromPlan(product: DailyCountPlanProduct) {
    startCount({
      productId: product.productId,
      sku: product.sku,
      name: product.name,
      category: product.category,
      brand: null,
      unit: product.unit,
      stockMilli: product.stockMilli,
      minStockMilli: product.minStockMilli,
      costMicros: 0,
      priceCents: 0,
      valueCents: 0,
      lastMovementAt: null,
    });
  }

  function startCount(row: InventoryRow) {
    setCountProduct(row);
    setCounted(String(row.stockMilli / 1000));
    setCountReason("");
    setError(null);
    setNotice(null);
  }

  async function handleAdjust() {
    if (!countProduct) return;
    const countedMilli = Math.round((Number(counted.replace(",", ".")) || 0) * 1000);
    setBusy(true);
    setError(null);
    try {
      const updated = await adjustStock(
        countProduct.productId,
        countedMilli,
        countReason.trim() || "Conteo físico desde inventario",
      );
      setNotice(
        `Stock de «${updated.name}» ajustado a ${formatQty(updated.stockMilli)} según conteo físico. El inventario diario de hoy debe regenerarse para reflejar el ajuste.`,
      );
      setCountProduct(null);
      setReloadToken((value) => value + 1);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerate(regenerate: boolean) {
    setBusy(true);
    setError(null);
    setNotice(null);
    setNeedsRegenerate(false);
    try {
      const created = await generateDailyInventory(dailyDate, regenerate);
      setNotice(
        `Inventario diario del ${created.date} generado: ${formatInt(created.productsCount)} productos, valor de cierre ${formatMoney(created.closingValueCents)}.`,
      );
      setSelectedDate(created.date);
      setReloadToken((value) => value + 1);
    } catch (reason: unknown) {
      const message = reason instanceof Error ? reason.message : String(reason);
      if (message.includes("Ya existe")) {
        setNeedsRegenerate(true);
      } else {
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleExportCsv() {
    const date = selectedDate ?? dailyDate;
    setBusy(true);
    setError(null);
    try {
      const csv = await exportDailyInventoryCsv(date);
      const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `inventario-diario-${date}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  const todayCashierBreakdown = (() => {
    const map = new Map<string, number>();
    for (const product of countPlan?.todaysProducts ?? []) {
      const name = product.assignedCashierName ?? "Sin cajero";
      map.set(name, (map.get(name) ?? 0) + 1);
    }
    return [...map.entries()].map(([name, count]) => ({ name, count }));
  })();

  function cashiersForCategoryToday(label: string): string {
    const map = new Map<string, number>();
    for (const product of countPlan?.todaysProducts ?? []) {
      if ((product.category ?? "Sin categoría") !== label) continue;
      const name = product.assignedCashierName ?? "Sin cajero";
      map.set(name, (map.get(name) ?? 0) + 1);
    }
    return [...map.entries()].map(([name, count]) => `${name} (${count})`).join(" · ");
  }

  const items = page?.items ?? [];
  const total = page?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;

  const dailyTotal = dailyDetail?.total ?? 0;
  const dailyPages = Math.max(1, Math.ceil(dailyTotal / DAILY_PAGE_SIZE));
  const dailyCurrentPage = Math.floor(dailyOffset / DAILY_PAGE_SIZE) + 1;
  const isTodayGenerated = summary?.todaySnapshotGenerated ?? false;

  return (
    <div className="page-stack">
      <section className="toolbar-card">
        <div>
          <h2 className="section-title"><Boxes size={19} /> Inventario y stock actual</h2>
          <p className="section-subtitle">Existencias valorizadas, conteo físico e inventario diario por producto.</p>
        </div>
        <button
          type="button"
          className="secondary-button"
          onClick={() => setReloadToken((value) => value + 1)}
          disabled={loading}
        >
          <RefreshCw size={16} className={loading ? "spin" : ""} /> Actualizar
        </button>
        <button
          type="button"
          className="primary-button"
          onClick={() => {
            setScanError(null);
            setScannerOpen(true);
          }}
          title="Contar inventario escaneando códigos con la cámara"
        >
          <Camera size={16} /> Escanear conteo
        </button>
      </section>

      {error ? <div className="inline-alert"><AlertTriangle size={16} /><span>{error}</span></div> : null}
      {notice ? <div className="inline-alert success"><CheckCircle2 size={16} /><span>{notice}</span></div> : null}
      {summary && !isTodayGenerated ? (
        <div className="inline-alert">
          <CalendarDays size={16} />
          <span>
            Aún no generas el inventario diario de hoy. Al cerrar el día, genera la foto de stock para comparar apertura vs. cierre.
          </span>
        </div>
      ) : null}
      {summary && summary.expiredProducts > 0 ? (
        <div className="inline-alert danger-alert">
          <AlertTriangle size={16} />
          <span>
            <strong>{formatInt(summary.expiredProducts)} productos vencidos</strong> con fecha registrada. Revísalos
            en Reportes → Próximos a vencer.
          </span>
        </div>
      ) : null}
      {summary && summary.expiringProducts > 0 ? (
        <div className="inline-alert">
          <AlertTriangle size={16} />
          <span>
            <strong>{formatInt(summary.expiringProducts)} productos</strong> vencen en los próximos 30 días.
          </span>
        </div>
      ) : null}

      {summary ? (
        <section className="stats-grid">
          <StatCard label="Valor del inventario" value={formatMoney(summary.inventoryValueCents)} hint={`${formatInt(summary.withStock)} de ${formatInt(summary.products)} productos con stock`} icon={CircleDollarSign} tone="blue" />
          <StatCard label="Sin stock" value={formatInt(summary.outOfStock)} hint={`${formatInt(summary.negativeStock)} en negativo`} icon={PackageSearch} tone="amber" />
          <StatCard label="Stock bajo" value={formatInt(summary.lowStock)} hint="En o bajo el mínimo configurado" icon={AlertTriangle} tone="rose" />
          <StatCard label="Movimientos de hoy" value={formatInt(summary.todayMovements)} hint={`Compras ${formatQty(summary.todayPurchasesMilli)} · Ventas ${formatQty(Math.abs(summary.todaySalesMilli))} · Ajustes ${formatQty(summary.todayAdjustmentsMilli)}`} icon={Scale} tone="teal" />
        </section>
      ) : null}

      {countProduct ? (
        <section className="card stock-adjust-box">
          <h3>Conteo físico — {countProduct.name}</h3>
          <p className="field-hint">
            Stock del sistema: <strong>{formatQty(countProduct.stockMilli)} {countProduct.unit.toLowerCase()}</strong> (SKU {countProduct.sku}).
            Ingresa el conteo real; la diferencia queda registrada en el kardex.
          </p>
          <div className="form-grid">
            <label className="field"><span>Cantidad contada</span>
              <input type="number" min="0" step="0.001" value={counted} onChange={(e) => setCounted(e.target.value)} autoFocus />
            </label>
            <label className="field"><span>Motivo</span>
              <input value={countReason} onChange={(e) => setCountReason(e.target.value)} placeholder="Conteo diario, merma, daño…" />
            </label>
          </div>
          <div className="purchase-pick-actions">
            <button type="button" className="primary-button" disabled={busy} onClick={() => void handleAdjust()}>
              {busy ? "Registrando…" : "Registrar ajuste"}
            </button>
            <button type="button" className="ghost-button" onClick={() => setCountProduct(null)}>Cancelar</button>
          </div>
        </section>
      ) : null}

      <section className="toolbar-card">
        <div className="search-box">
          <Search size={18} />
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por nombre, SKU o código de barras…" aria-label="Buscar en inventario" />
        </div>
        <div className="toolbar-actions">
          <div className="doc-toggle" role="group" aria-label="Filtro de stock">
            {([
              ["all", "Todos"],
              ["low", "Stock bajo"],
              ["out", "Sin stock"],
              ["negative", "Negativo"],
            ] as Array<[string, string]>).map(([value, label]) => (
              <button key={value} type="button" className={filter === value ? "active" : ""} onClick={() => { setFilter(value); setOffset(0); }}>
                {label}
              </button>
            ))}
          </div>
          <span className="result-count">{loading ? "Buscando…" : `${formatInt(total)} productos`}</span>
        </div>
      </section>

      <section className="card table-card">
        <div className="table-wrap">
          <table className="data-table inventory-table">
            <thead>
              <tr>
                <th>Producto</th>
                <th>Código</th>
                <th className="align-right">Costo</th>
                <th className="align-right">Precio</th>
                <th className="align-right">Stock</th>
                <th className="align-right">Valor</th>
                <th>Último movimiento</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((row) => {
                const isOut = row.stockMilli <= 0;
                const isLow = row.minStockMilli > 0 && row.stockMilli <= row.minStockMilli;
                return (
                  <tr key={row.productId}>
                    <td>
                      <div className="product-cell">
                        <strong>{row.name}</strong>
                        <span>{row.category ?? "Sin categoría"}{row.brand ? ` · ${row.brand}` : ""}</span>
                      </div>
                    </td>
                    <td className="mono muted-cell">{row.sku}</td>
                    <td className="align-right muted-cell">{formatCost(row.costMicros)}</td>
                    <td className="align-right">{formatMoney(row.priceCents)}</td>
                    <td className="align-right">
                      <span className={`stock-pill${isOut ? " out" : isLow ? " low" : ""}`}>
                        {formatQty(row.stockMilli)} {row.unit.toLowerCase()}
                      </span>
                    </td>
                    <td className="align-right strong-cell">{formatMoney(row.valueCents)}</td>
                    <td className="muted-cell">{row.lastMovementAt ? formatDate(row.lastMovementAt) : "—"}</td>
                    <td className="align-right">
                      <button type="button" className="ghost-button tiny" onClick={() => startCount(row)}>Contar</button>
                    </td>
                  </tr>
                );
              })}
              {!loading && items.length === 0 ? (
                <tr><td colSpan={8}><div className="empty-state compact"><PackageSearch size={28} /><strong>Sin productos para este filtro</strong><p>Prueba con otro filtro o importa el catálogo.</p></div></td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div className="table-footer">
          <span>Página {currentPage} de {totalPages} · {formatInt(total)} registros</span>
          <div className="pagination">
            <button type="button" className="icon-button" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))} title="Anterior"><ChevronLeft size={17} /></button>
            <button type="button" className="icon-button" disabled={offset + PAGE_SIZE >= total || loading} onClick={() => setOffset(offset + PAGE_SIZE)} title="Siguiente"><ChevronRight size={17} /></button>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div><h2><ClipboardList size={17} /> Inventario diario</h2><p>Foto del stock por producto: apertura + compras − ventas ± ajustes = cierre, valorizada a costo.</p></div>
          <CalendarDays size={19} className="card-icon" />
        </div>
        <div className="daily-generate-bar">
          <label className="field"><span>Fecha del inventario</span>
            <input type="date" value={dailyDate} max={todayLocal()} onChange={(e) => { setDailyDate(e.target.value); setNeedsRegenerate(false); }} />
          </label>
          <button type="button" className="primary-button" disabled={busy} onClick={() => void handleGenerate(false)}>
            Generar inventario del día
          </button>
          {needsRegenerate ? (
            <span className="daily-regenerate">
              Ya existe uno para esta fecha.
              <button type="button" className="secondary-button" disabled={busy} onClick={() => void handleGenerate(true)}>
                <RefreshCw size={15} /> Regenerar
              </button>
            </span>
          ) : null}
          <button type="button" className="secondary-button" disabled={busy || !selectedDate} onClick={() => void handleExportCsv()}>
            <Download size={16} /> Exportar CSV
          </button>
          <span className="daily-status">
            {isTodayGenerated ? "El inventario de hoy ya fue generado." : "El inventario de hoy está pendiente."}
          </span>
        </div>

        <div className="count-plan">
          <div className="count-plan-head">
            <div>
              <h3><CalendarDays size={16} /> Plan de conteo por categorías — ciclo de 30 días</h3>
              <p>
                {countPlan
                  ? `Día ${countPlan.cycleDay} de ${countPlan.cycleLength} (ciclo desde el ${countPlan.cycleStartDate}) · ${formatInt(countPlan.totalProducts)} productos en total · ${formatInt(countPlan.perDayTarget)} por día aprox. En 30 días se repasa todo el catálogo, ordenado por categoría.`
                  : "Cargando el plan de conteo…"}
              </p>
            </div>
            <div className="count-plan-nav">
              <button type="button" className="icon-button" onClick={() => shiftDailyDate(-1)} title="Día anterior del plan" aria-label="Día anterior del plan">
                <ChevronLeft size={16} />
              </button>
              <button type="button" className="secondary-button tiny-button" onClick={() => { setDailyDate(todayLocal()); setNeedsRegenerate(false); }}>
                Hoy
              </button>
              <button type="button" className="icon-button" onClick={() => shiftDailyDate(1)} disabled={dailyDate >= todayLocal()} title="Día siguiente del plan" aria-label="Día siguiente del plan">
                <ChevronRight size={16} />
              </button>
            </div>
          </div>

          {countPlan ? (
            <>
              {countPlan.cashiers.length === 0 ? (
                <div className="inline-alert" style={{ marginTop: 12 }}>
                  <AlertTriangle size={16} />
                  <span>
                    No hay cajeros activos con rol <strong>CASHIER</strong>: el plan queda sin asignar.
                    Crea o activa un cajero en Configuración → Usuarios para repartir el conteo diario.
                  </span>
                </div>
              ) : (
                <div className="count-plan-cashiers" role="status">
                  <span>Asignado hoy a:</span>
                  {todayCashierBreakdown.length > 0 ? (
                    todayCashierBreakdown.map((entry) => (
                      <span key={entry.name} className="cashier-pill">
                        {entry.name} <strong>{formatInt(entry.count)}</strong>
                      </span>
                    ))
                  ) : (
                    <span className="muted-cell">ningún producto hoy</span>
                  )}
                  <span className="muted-cell">· Cajeros del ciclo: {countPlan.cashiers.map((c) => c.name).join(", ")}</span>
                </div>
              )}

              <div className="count-plan-today">
                <strong>
                  Asignados para el {countPlan.date}: {formatInt(countPlan.todaysProducts.length)} producto(s)
                  {countPlan.days[countPlan.cycleDay - 1]?.categories.length
                    ? ` · ${countPlan.days[countPlan.cycleDay - 1].categories.join(", ")}`
                    : ""}
                </strong>
                {countPlan.todaysProducts.length > 0 ? (
                  <div className="count-plan-list">
                    {countPlan.todaysProducts.map((product) => {
                      const isOut = product.stockMilli <= 0;
                      const isLow = product.minStockMilli > 0 && product.stockMilli <= product.minStockMilli;
                      return (
                        <div className="count-plan-item" key={product.productId}>
                          <div className="count-plan-item-copy">
                            <strong>{product.name}</strong>
                            <small>
                              {product.sku} · {product.category ?? "Sin categoría"} ·{" "}
                              <span className="cashier-pill">{product.assignedCashierName ?? "Sin cajero"}</span> · sistema{" "}
                              <span className={`stock-pill${isOut ? " out" : isLow ? " low" : ""}`}>
                                {formatQty(product.stockMilli)} {product.unit.toLowerCase()}
                              </span>
                            </small>
                          </div>
                          <button type="button" className="ghost-button tiny" onClick={() => startCountFromPlan(product)}>
                            Contar
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="field-hint">
                    Este día del ciclo no tiene productos asignados (el catálogo ya se reparte en menos de 30 días). Avanza al día siguiente con el botón ›.
                  </p>
                )}
              </div>

              <div className="table-wrap">
                <table className="data-table count-plan-table">
                  <thead>
                    <tr>
                      <th>Categoría</th>
                      <th className="align-right">Productos</th>
                      <th>Día(s) de conteo en el ciclo</th>
                      <th className="align-right">Hoy</th>
                      <th>Cajero(s) hoy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {countPlan.categories.map((category) => (
                      <tr key={category.label} className={category.todayCount > 0 ? "row-selected" : ""}>
                        <td><strong>{category.label}</strong></td>
                        <td className="align-right">{formatInt(category.productCount)}</td>
                        <td className="muted-cell">
                          {category.assignedDays.map((day) => `Día ${day}`).join(", ")}
                        </td>
                        <td className="align-right">
                          {category.todayCount > 0 ? (
                            <span className="stock-pill">{formatInt(category.todayCount)} hoy</span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="muted-cell">
                          {category.todayCount > 0 ? cashiersForCategoryToday(category.label) : "—"}
                        </td>
                      </tr>
                    ))}
                    {countPlan.categories.length === 0 ? (
                      <tr><td colSpan={5}><p className="cash-empty">Aún no hay productos en el catálogo para repartir en el plan.</p></td></tr>
                    ) : null}
                  </tbody>
                </table>
              </div>

              <div className="count-plan-days">
                <strong>Asignación por día del ciclo</strong>
                <div className="table-wrap count-plan-days-scroll">
                  <table className="data-table count-plan-table" style={{ marginTop: 8 }}>
                    <thead>
                      <tr>
                        <th>Día</th>
                        <th>Fecha</th>
                        <th className="align-right">Productos</th>
                        <th>Cajero(s) asignado(s)</th>
                        <th>Categorías del día</th>
                      </tr>
                    </thead>
                    <tbody>
                      {countPlan.days.map((day) => (
                        <tr key={day.day} className={day.day === countPlan.cycleDay ? "row-selected" : ""}>
                          <td className="mono">{day.day}</td>
                          <td className="mono">{day.date}</td>
                          <td className="align-right">{formatInt(day.productCount)}</td>
                          <td>
                            {day.assignments.length > 0
                              ? day.assignments.map((a) => (
                                  <span key={a.cashierId ?? "__none__"} className="cashier-pill" style={{ marginRight: 6 }}>
                                    {a.cashierName ?? "Sin cajero"} <strong>{formatInt(a.productCount)}</strong>
                                  </span>
                                ))
                              : "—"}
                          </td>
                          <td className="muted-cell">{day.categories.join(", ") || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : null}
        </div>

        <div className="table-wrap">
          <table className="data-table daily-snapshots-table">
            <thead><tr><th>Fecha</th><th className="align-right">Productos</th><th className="align-right">Valor apertura</th><th className="align-right">Valor cierre</th><th className="align-right">Compras (uds.)</th><th className="align-right">Ventas (uds.)</th><th>Generado</th><th /></tr></thead>
            <tbody>
              {snapshots.map((row) => (
                <tr key={row.id} className={row.date === selectedDate ? "row-selected" : ""}>
                  <td className="mono"><strong>{row.date}</strong>{row.date === todayLocal() ? <small className="block-muted">Hoy</small> : null}</td>
                  <td className="align-right">{formatInt(row.productsCount)}</td>
                  <td className="align-right muted-cell">{formatMoney(row.openingValueCents)}</td>
                  <td className="align-right strong-cell">{formatMoney(row.closingValueCents)}</td>
                  <td className="align-right text-green">+{formatQty(row.purchasesMilli)}</td>
                  <td className="align-right text-rose">{formatQty(row.salesMilli)}</td>
                  <td className="muted-cell">{formatDate(row.generatedAt)}{row.generatedBy ? ` · ${row.generatedBy}` : ""}</td>
                  <td className="align-right">
                    <button type="button" className="ghost-button tiny" onClick={() => { setSelectedDate(row.date); setDailyDate(row.date); setDailyOffset(0); }}>
                      Ver detalle
                    </button>
                  </td>
                </tr>
              ))}
              {snapshots.length === 0 ? (
                <tr><td colSpan={8}><p className="cash-empty">Aún no generas ningún inventario diario. Elige una fecha y pulsa «Generar inventario del día».</p></td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      {dailyDetail ? (
        <section className="table-card">
          <div className="card-header with-padding">
            <div>
              <h2>Detalle — {dailyDetail.snapshot.date}</h2>
              <p>
                {formatInt(dailyDetail.snapshot.productsCount)} productos · apertura {formatMoney(dailyDetail.snapshot.openingValueCents)} → cierre {formatMoney(dailyDetail.snapshot.closingValueCents)}
              </p>
            </div>
          </div>
          <div className="search-box padded-search">
            <Search size={18} />
            <input type="search" value={dailySearch} onChange={(e) => setDailySearch(e.target.value)} placeholder="Filtrar el detalle por producto o SKU…" aria-label="Filtrar detalle del inventario diario" />
            <span className="result-count">{formatInt(dailyTotal)} productos</span>
          </div>
          <div className="table-wrap">
            <table className="data-table daily-detail-table">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th className="align-right">Apertura</th>
                  <th className="align-right">Compras</th>
                  <th className="align-right">Ventas</th>
                  <th className="align-right">Anulac.</th>
                  <th className="align-right">Ajustes</th>
                  <th className="align-right">Cierre</th>
                  <th className="align-right">Costo</th>
                  <th className="align-right">Valor cierre</th>
                </tr>
              </thead>
              <tbody>
                {dailyDetail.items.map((item) => (
                  <tr key={item.sku}>
                    <td>
                      <div className="product-cell">
                        <strong>{item.name}</strong>
                        <span className="mono">{item.sku}</span>
                      </div>
                    </td>
                    <td className="align-right">{formatQty(item.openingMilli)}</td>
                    <td className={`align-right ${item.purchasesMilli > 0 ? "text-green" : "muted-cell"}`}>{signedQty(item.purchasesMilli)}</td>
                    <td className={`align-right ${item.salesMilli < 0 ? "text-rose" : "muted-cell"}`}>{signedQty(item.salesMilli)}</td>
                    <td className={`align-right ${item.cancellationsMilli > 0 ? "text-green" : "muted-cell"}`}>{signedQty(item.cancellationsMilli)}</td>
                    <td className={`align-right ${item.adjustmentsMilli < 0 ? "text-rose" : item.adjustmentsMilli > 0 ? "text-green" : "muted-cell"}`}>{signedQty(item.adjustmentsMilli)}</td>
                    <td className="align-right strong-cell">{formatQty(item.closingMilli)} {item.unit.toLowerCase()}</td>
                    <td className="align-right muted-cell">{formatCost(item.unitCostMicros)}</td>
                    <td className="align-right strong-cell">{formatMoney(item.valueCents)}</td>
                  </tr>
                ))}
                {dailyDetail.items.length === 0 ? (
                  <tr><td colSpan={9}><p className="cash-empty">Sin productos para este filtro en el inventario del {dailyDetail.snapshot.date}.</p></td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <div className="table-footer">
            <span>Página {dailyCurrentPage} de {dailyPages} · {formatInt(dailyTotal)} productos — usa «Exportar CSV» para el detalle completo.</span>
            <div className="pagination">
              <button type="button" className="icon-button" disabled={dailyOffset === 0} onClick={() => setDailyOffset(Math.max(0, dailyOffset - DAILY_PAGE_SIZE))} title="Anterior"><ChevronLeft size={17} /></button>
              <button type="button" className="icon-button" disabled={dailyOffset + DAILY_PAGE_SIZE >= dailyTotal} onClick={() => setDailyOffset(dailyOffset + DAILY_PAGE_SIZE)} title="Siguiente"><ChevronRight size={17} /></button>
            </div>
          </div>
        </section>
      ) : null}

      {scannerOpen ? (
        <Suspense fallback={null}>
          <BarcodeScanner
            open={scannerOpen}
            title="Conteo con cámara"
            continuous
            onClose={() => setScannerOpen(false)}
            onDetected={(code) => void handleScanCode(code)}
            footer={
              <>
                {scanError ? (
                  <div className="inline-alert">
                    <AlertTriangle size={16} />
                    <span>{scanError}</span>
                  </div>
                ) : null}
                {scanEntries.length > 0 ? (
                  <>
                    <div className="scan-session-list">
                      {scanEntries.map((entry) => (
                        <div className="scan-session-row" key={entry.product.id}>
                          <div>
                            <strong>{entry.product.name}</strong>
                            <small>
                              {entry.product.sku} · sistema {formatQty(entry.product.stockMilli)}{" "}
                              {entry.product.unit.toLowerCase()} · {entry.scans} escaneo(s)
                            </small>
                          </div>
                          <button
                            type="button"
                            className="icon-button tiny"
                            title="Quitar uno"
                            onClick={() => adjustScanEntry(entry.product.id, -entry.factorMilli)}
                          >
                            <Minus size={14} />
                          </button>
                          <strong>{formatQty(entry.countedMilli)}</strong>
                          <span>
                            <button
                              type="button"
                              className="icon-button tiny"
                              title="Agregar uno"
                              onClick={() => adjustScanEntry(entry.product.id, entry.factorMilli)}
                            >
                              <Plus size={14} />
                            </button>
                            <button
                              type="button"
                              className="ghost-button danger tiny"
                              title="Quitar de la lista"
                              onClick={() => removeScanEntry(entry.product.id)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="scan-session-actions">
                      <button
                        type="button"
                        className="primary-button"
                        disabled={applyingCounts}
                        onClick={() => void applyScanCounts()}
                      >
                        <CheckCircle2 size={16} />
                        {applyingCounts
                          ? "Ajustando…"
                          : `Finalizar y ajustar stock (${scanEntries.length})`}
                      </button>
                      <button
                        type="button"
                        className="ghost-button"
                        disabled={applyingCounts}
                        onClick={() => {
                          setScanEntries([]);
                          setScanError(null);
                        }}
                      >
                        Descartar conteo
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="field-hint">
                    Sin productos escaneados todavía. Cada escaneo suma 1 unidad base del producto al conteo.
                  </p>
                )}
              </>
            }
          />
        </Suspense>
      ) : null}
    </div>
  );
}
