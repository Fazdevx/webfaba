import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  PackageSearch,
} from "lucide-react";
import { getMyDailyCountPlan, recordDailyCount } from "../api";
import { formatInt, formatQty } from "../format";
import type { DailyCountPlan, DailyCountPlanProduct, UserInfo } from "../types";

const PAGE_SIZE = 10;

function todayLocal(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function shiftDate(date: string, deltaDays: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const next = new Date(Date.UTC(year, month - 1, day) + deltaDays * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

function categoryLabel(product: DailyCountPlanProduct): string {
  return product.category ?? "Sin categoría";
}

export function MyDailyInventory({ user }: { user: UserInfo }) {
  const [date, setDate] = useState(todayLocal());
  const [view, setView] = useState<"day" | "general">("day");
  const [plan, setPlan] = useState<DailyCountPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [page, setPage] = useState(0);
  const [counting, setCounting] = useState<DailyCountPlanProduct | null>(null);
  const [counted, setCounted] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getMyDailyCountPlan(date)
      .then((next) => {
        if (!cancelled) {
          setPlan(next);
          setLoading(false);
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setPlan(null);
          setLoading(false);
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [date, reloadToken]);

  useEffect(() => {
    setPage(0);
  }, [date, selectedCategory, view]);

  const todayCategories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const product of plan?.todaysProducts ?? []) {
      const label = categoryLabel(product);
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts.entries()].map(([label, count]) => ({ label, count }));
  }, [plan]);

  const filteredProducts = useMemo(() => {
    const products = plan?.todaysProducts ?? [];
    return selectedCategory === "all"
      ? products
      : products.filter((p) => categoryLabel(p) === selectedCategory);
  }, [plan, selectedCategory]);

  const pageCount = Math.max(1, Math.ceil(filteredProducts.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageProducts = filteredProducts.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
  const isFutureDate = date > todayLocal();

  function openCount(product: DailyCountPlanProduct) {
    setCounting(product);
    setCounted(String(product.stockMilli / 1000));
    setError(null);
    setNotice(null);
  }

  async function handleRecordCount() {
    if (!counting) return;
    const countedMilli = Math.round((Number(counted.replace(",", ".")) || 0) * 1000);
    setBusy(true);
    setError(null);
    try {
      const updated = await recordDailyCount(counting.productId, countedMilli, date);
      setNotice(`Conteo de «${updated.name}» registrado: stock ajustado a ${formatQty(updated.stockMilli)}.`);
      setCounting(null);
      setReloadToken((value) => value + 1);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  const myCycleTotal = plan ? plan.days.reduce((acc, day) => acc + day.productCount, 0) : 0;

  return (
    <div className="page-stack">
      <section className="toolbar-card">
        <div className="search-box" style={{ maxWidth: 260 }}>
          <CalendarDays size={18} />
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value || todayLocal())}
            aria-label="Fecha del inventario diario"
          />
        </div>
        <div className="toolbar-actions">
          <button type="button" className="icon-button" onClick={() => setDate(shiftDate(date, -1))} title="Día anterior" aria-label="Día anterior">
            <ChevronLeft size={16} />
          </button>
          <button type="button" className="secondary-button tiny-button" onClick={() => setDate(todayLocal())}>
            Hoy
          </button>
          <button type="button" className="icon-button" onClick={() => setDate(shiftDate(date, 1))} title="Día siguiente" aria-label="Día siguiente">
            <ChevronRight size={16} />
          </button>
          <div className="doc-toggle" role="group" aria-label="Vista del inventario diario">
            <button type="button" className={view === "day" ? "active" : ""} onClick={() => setView("day")}>
              Por día
            </button>
            <button type="button" className={view === "general" ? "active" : ""} onClick={() => setView("general")}>
              Vista general
            </button>
          </div>
        </div>
      </section>

      {error ? (
        <div className="inline-alert">
          <AlertTriangle size={16} />
          <span>{error}</span>
        </div>
      ) : null}
      {notice ? (
        <div className="inline-alert success">
          <CheckCircle2 size={16} />
          <span>{notice}</span>
        </div>
      ) : null}

      {view === "day" ? (
        <section className="card">
          <div className="card-header">
            <div>
              <h2>
                <ClipboardCheck size={16} /> Asignados para el {date}
                {plan ? ` · día ${plan.cycleDay} de ${plan.cycleLength} del ciclo` : ""}
              </h2>
              <p>
                {loading
                  ? "Cargando tu asignación…"
                  : `${formatInt(plan?.todaysProducts.length ?? 0)} producto(s) asignados a ${user.fullName}. Toca una categoría para ver solo sus productos.`}
              </p>
            </div>
          </div>

          <div className="filter-chips" role="group" aria-label="Categorías de mi inventario diario" style={{ marginTop: 0 }}>
            <button
              type="button"
              className={`filter-chip${selectedCategory === "all" ? " active" : ""}`}
              onClick={() => setSelectedCategory("all")}
              aria-pressed={selectedCategory === "all"}
            >
              Todas <span className="chip-count">{formatInt(plan?.todaysProducts.length ?? 0)}</span>
            </button>
            {todayCategories.map((category) => (
              <button
                key={category.label}
                type="button"
                className={`filter-chip${selectedCategory === category.label ? " active" : ""}`}
                onClick={() => setSelectedCategory(category.label)}
                aria-pressed={selectedCategory === category.label}
              >
                {category.label} <span className="chip-count">{formatInt(category.count)}</span>
              </button>
            ))}
          </div>

          {counting ? (
            <section className="card stock-adjust-box" style={{ marginTop: 14 }}>
              <h3>Conteo físico — {counting.name}</h3>
              <p className="field-hint">
                Stock del sistema: <strong>{formatQty(counting.stockMilli)} {counting.unit.toLowerCase()}</strong> (SKU {counting.sku}).
                Ingresa el conteo real; la diferencia queda registrada en el kardex.
              </p>
              <div className="form-grid">
                <label className="field">
                  <span>Cantidad contada</span>
                  <input type="number" min="0" step="0.001" value={counted} onChange={(e) => setCounted(e.target.value)} autoFocus />
                </label>
              </div>
              <div className="purchase-pick-actions">
                <button type="button" className="primary-button" disabled={busy} onClick={() => void handleRecordCount()}>
                  {busy ? "Registrando…" : "Registrar conteo"}
                </button>
                <button type="button" className="ghost-button" disabled={busy} onClick={() => setCounting(null)}>
                  Cancelar
                </button>
              </div>
            </section>
          ) : null}

          {!loading && filteredProducts.length === 0 ? (
            <div className="empty-state compact">
              <PackageSearch size={28} />
              <strong>{(plan?.todaysProducts.length ?? 0) === 0 ? "Sin productos asignados hoy" : "Sin productos en esta categoría hoy"}</strong>
              <p>
                {(plan?.todaysProducts.length ?? 0) === 0
                  ? "Para esta fecha no tienes productos asignados (puede ser el día de otro cajero o un día del ciclo sin bloque). Revisa la vista general para ver tus próximos días."
                  : "Elige otra categoría o revisa todas con «Todas»."}
              </p>
            </div>
          ) : (
            <div className="count-plan-list" style={{ maxHeight: "none" }}>
              {pageProducts.map((product) => {
                const isOut = product.stockMilli <= 0;
                const isLow = product.minStockMilli > 0 && product.stockMilli <= product.minStockMilli;
                return (
                  <div className="count-plan-item" key={product.productId}>
                    <div className="count-plan-item-copy">
                      <strong>{product.name}</strong>
                      <small>
                        {product.sku} · {categoryLabel(product)} · sistema{" "}
                        <span className={`stock-pill${isOut ? " out" : isLow ? " low" : ""}`}>
                          {formatQty(product.stockMilli)} {product.unit.toLowerCase()}
                        </span>
                      </small>
                    </div>
                    <button
                      type="button"
                      className="ghost-button tiny"
                      disabled={isFutureDate}
                      title={isFutureDate ? "Aún no es la fecha de este conteo" : "Contar este producto"}
                      onClick={() => openCount(product)}
                    >
                      Contar
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {filteredProducts.length > 0 ? (
            <div className="table-footer" style={{ paddingLeft: 0, paddingRight: 0 }}>
              <span>
                Página {safePage + 1} de {pageCount} · {formatInt(filteredProducts.length)} asignados
                {selectedCategory !== "all" ? ` en ${selectedCategory}` : ""}
              </span>
              <div className="pagination">
                <button type="button" className="icon-button" disabled={safePage === 0 || loading} onClick={() => setPage(Math.max(0, safePage - 1))} title="Anterior" aria-label="Página anterior">
                  <ChevronLeft size={17} />
                </button>
                <button type="button" className="icon-button" disabled={safePage + 1 >= pageCount || loading} onClick={() => setPage(safePage + 1)} title="Siguiente" aria-label="Página siguiente">
                  <ChevronRight size={17} />
                </button>
              </div>
            </div>
          ) : null}
        </section>
      ) : (
        <section className="card">
          <div className="card-header">
            <div>
              <h2><CalendarDays size={16} /> Vista general del ciclo</h2>
              <p>
                {plan
                  ? `Ciclo desde el ${plan.cycleStartDate}: te corresponden ${formatInt(myCycleTotal)} producto(s) en 30 días. Toca «Ver» en un día para abrir tu lista de ese día.`
                  : "Cargando el ciclo…"}
              </p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table count-plan-table" style={{ marginTop: 0 }}>
              <thead>
                <tr>
                  <th>Día</th>
                  <th>Fecha</th>
                  <th className="align-right">Asignados a mí</th>
                  <th>Categorías</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(plan?.days ?? []).map((day) => (
                  <tr key={day.day} className={day.day === plan?.cycleDay ? "row-selected" : ""}>
                    <td className="mono">{day.day}</td>
                    <td className="mono">{day.date}</td>
                    <td className="align-right">{formatInt(day.productCount)}</td>
                    <td className="muted-cell">{day.categories.join(", ") || "—"}</td>
                    <td className="align-right">
                      <button
                        type="button"
                        className="ghost-button tiny"
                        onClick={() => {
                          setDate(day.date);
                          setView("day");
                        }}
                      >
                        Ver
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {plan && plan.categories.length > 0 ? (
            <div className="table-wrap" style={{ marginTop: 18 }}>
              <table className="data-table count-plan-table" style={{ marginTop: 0 }}>
                <thead>
                  <tr>
                    <th>Mis categorías en el ciclo</th>
                    <th className="align-right">Mis productos</th>
                    <th>Día(s) en los que me toca</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.categories.map((category) => (
                    <tr key={category.label}>
                      <td><strong>{category.label}</strong></td>
                      <td className="align-right">{formatInt(category.productCount)}</td>
                      <td className="muted-cell">{category.assignedDays.map((d) => `Día ${d}`).join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}
