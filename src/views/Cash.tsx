import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  CheckCircle2,
  Clock,
  Lock,
  Printer,
  RefreshCw,
  Wallet,
} from "lucide-react";
import {
  addCashMovement,
  closeCashSession,
  getCashSessionDetail,
  getOpenCashSession,
  listCashSessions,
  openCashSession,
} from "../api";
import { centsToInput, formatDate, formatMoney, parseMoneyToCents } from "../format";
import type { CashSessionDetail, CashSessionRow } from "../types";

const METHOD_LABELS: Record<string, string> = {
  EFECTIVO: "Efectivo",
  YAPE: "Yape",
  PLIN: "Plin",
  TARJETA: "Tarjeta",
  TRANSFERENCIA: "Transferencia",
};

function methodLabel(method: string) {
  return METHOD_LABELS[method] ?? method;
}

const DENOMINATIONS: Array<{ cents: number; label: string }> = [
  { cents: 20000, label: "200" },
  { cents: 10000, label: "100" },
  { cents: 5000, label: "50" },
  { cents: 2000, label: "20" },
  { cents: 1000, label: "10" },
  { cents: 500, label: "5" },
  { cents: 100, label: "1" },
  { cents: 50, label: "0.50" },
  { cents: 20, label: "0.20" },
  { cents: 10, label: "0.10" },
];

export function Cash() {
  const [session, setSession] = useState<CashSessionDetail | null>(null);
  const [history, setHistory] = useState<CashSessionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [openingInput, setOpeningInput] = useState("0.00");
  const [openingNotes, setOpeningNotes] = useState("");

  const [movementType, setMovementType] = useState<"IN" | "OUT">("IN");
  const [movementAmount, setMovementAmount] = useState("");
  const [movementReason, setMovementReason] = useState("");

  const [countedInput, setCountedInput] = useState("");
  const [countedYapeInput, setCountedYapeInput] = useState("");
  const [closeNotes, setCloseNotes] = useState("");
  const [showClose, setShowClose] = useState(false);

  const [expenseType, setExpenseType] = useState<"GASTO" | "RETIRO_DUENO" | "OTRO">("GASTO");
  const [expenseDescription, setExpenseDescription] = useState("");
  const [expenseAmount, setExpenseAmount] = useState("");

  const [reportDetail, setReportDetail] = useState<CashSessionDetail | null>(null);
  const [denomCounts, setDenomCounts] = useState<Record<number, string>>({});

  const denomTotalCents = DENOMINATIONS.reduce(
    (sum, d) => sum + d.cents * (Number.parseInt(denomCounts[d.cents] ?? "0", 10) || 0),
    0,
  );

  function handleDenomChange(cents: number, value: string) {
    const cleaned = value.replace(/[^0-9]/g, "").slice(0, 6);
    const next = { ...denomCounts, [cents]: cleaned };
    setDenomCounts(next);
    const total = DENOMINATIONS.reduce(
      (sum, d) => sum + d.cents * (Number.parseInt(next[d.cents] ?? "0", 10) || 0),
      0,
    );
    setCountedInput(centsToInput(total));
  }

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    Promise.all([getOpenCashSession(), listCashSessions(20)])
      .then(([current, rows]) => {
        setSession(current);
        setHistory(rows);
        if (current) {
          setCountedInput(centsToInput(current.expectedLiveCents));
          setCountedYapeInput(centsToInput(current.yapeSalesCents));
        }
      })
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const countedCents = parseMoneyToCents(countedInput);
  const expectedLive = session?.expectedLiveCents ?? 0;
  const projectedDifference = countedCents - expectedLive;
  const countedYapeCents = parseMoneyToCents(countedYapeInput);
  const yapeExpected = session?.yapeSalesCents ?? 0;
  const projectedYapeDifference = countedYapeCents - yapeExpected;

  const movementsTotal = useMemo(() => {
    if (!session) return 0;
    return session.cashInCents - session.cashOutCents;
  }, [session]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  function handleOpen() {
    void run(async () => {
      const current = await openCashSession(
        parseMoneyToCents(openingInput),
        openingNotes.trim() || undefined,
      );
      setSession(current);
      setCountedInput(centsToInput(current.expectedLiveCents));
      setCountedYapeInput(centsToInput(current.yapeSalesCents));
      setOpeningNotes("");
      setNotice(`Caja abierta con ${formatMoney(current.openingCents)}.`);
      setHistory(await listCashSessions(20));
    });
  }

  function handleMovement() {
    const amount = parseMoneyToCents(movementAmount);
    if (amount <= 0) {
      setError("Ingresa un monto mayor que cero.");
      return;
    }
    void run(async () => {
      const current = await addCashMovement(
        movementType,
        amount,
        movementReason.trim() || undefined,
      );
      setSession(current);
      setCountedInput(centsToInput(current.expectedLiveCents));
      setCountedYapeInput(centsToInput(current.yapeSalesCents));
      setMovementAmount("");
      setMovementReason("");
      setNotice(
        movementType === "IN"
          ? `Ingreso de ${formatMoney(amount)} registrado.`
          : `Retiro de ${formatMoney(amount)} registrado.`,
      );
    });
  }

  function handleExpense() {
    const amount = parseMoneyToCents(expenseAmount);
    if (amount <= 0) {
      setError("Ingresa el monto del gasto o retiro.");
      return;
    }
    const label =
      expenseType === "GASTO"
        ? "Gasto minimarket"
        : expenseType === "RETIRO_DUENO"
          ? "Retiro del dueño"
          : "Retiro";
    const description = expenseDescription.trim() || label;
    void run(async () => {
      const current = await addCashMovement("OUT", amount, `[${label}] ${description}`);
      setSession(current);
      setCountedInput(centsToInput(current.expectedLiveCents));
      setExpenseAmount("");
      setExpenseDescription("");
      setNotice(
        `${label} de ${formatMoney(amount)} anotado: baja el efectivo esperado del cierre.`,
      );
    });
  }

  function differenceLabel(cents: number): string {
    if (cents > 0) return `Sobrante ${formatMoney(cents)}`;
    if (cents < 0) return `Faltante ${formatMoney(-cents)}`;
    return "Exacto";
  }

  function handleClose() {
    void run(async () => {
      const denomSummary = DENOMINATIONS.filter(
        (d) => (Number.parseInt(denomCounts[d.cents] ?? "0", 10) || 0) > 0,
      )
        .map((d) => `S/${d.label}×${denomCounts[d.cents]}`)
        .join(", ");
      const notesParts = [closeNotes.trim()];
      if (denomSummary) {
        notesParts.push(`Arqueo por denominaciones: ${denomSummary}`);
      }
      const combinedNotes = notesParts.filter(Boolean).join(" · ");
      const closed = await closeCashSession(
        countedCents,
        countedYapeCents,
        combinedNotes || undefined,
      );
      setSession(null);
      setShowClose(false);
      setCloseNotes("");
      setDenomCounts({});
      setReportDetail(closed);
      setOpeningInput(centsToInput(closed.countedCents));
      setNotice(
        `Caja cerrada. Efectivo: ${differenceLabel(closed.differenceCents)} · Yape: ${differenceLabel(closed.yapeDifferenceCents)}.`,
      );
      setHistory(await listCashSessions(20));
    });
  }

  function handleViewReport(sessionId: string) {
    setError(null);
    getCashSessionDetail(sessionId)
      .then((detail) => {
        setReportDetail(detail);
        setNotice(null);
      })
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      );
  }

  return (
    <div className="page-stack">
      <section className="toolbar-card">
        <div>
          <h2 className="section-title">
            <Wallet size={19} /> {session ? "Caja abierta" : "Apertura de caja"}
          </h2>
          <p className="section-subtitle">
            {session
              ? `Turno iniciado el ${formatDate(session.openedAt)} · ${session.salesCount} ventas`
              : "Declara el efectivo inicial para empezar a vender."}
          </p>
        </div>
        <div className="toolbar-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={load}
            disabled={loading}
          >
            <RefreshCw size={16} className={loading ? "spin" : ""} />
            Actualizar
          </button>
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

      {!loading && !session ? (
        <section className="card cash-open-card">
          <div className="cash-open-copy">
            <span className="badge badge-amber">
              <Lock size={13} /> Caja cerrada
            </span>
            <h2>No hay una caja abierta</h2>
            <p>
              Cuenta el efectivo del cajón y declara el monto inicial. Las ventas
              quedarán asociadas a este turno hasta que cierres la caja.
            </p>
          </div>
          <div className="cash-open-form">
            <label className="field">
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
            <label className="field">
              <span>Nota (opcional)</span>
              <input
                type="text"
                value={openingNotes}
                onChange={(event) => setOpeningNotes(event.target.value)}
                placeholder="Turno mañana, caja 1…"
              />
            </label>
            <button
              type="button"
              className="primary-button"
              onClick={handleOpen}
              disabled={busy}
            >
              <Wallet size={17} />
              {busy ? "Abriendo…" : "Abrir caja"}
            </button>
          </div>
        </section>
      ) : null}

      {session ? (
        <>
          <div className="stats-grid">
            <article className="stat-card">
              <div className="stat-icon">
                <Banknote size={20} />
              </div>
              <div>
                <span>Efectivo inicial</span>
                <strong>{formatMoney(session.openingCents)}</strong>
              </div>
            </article>
            <article className="stat-card tone-blue">
              <div className="stat-icon">
                <ArrowUpRight size={20} />
              </div>
              <div>
                <span>Ventas en efectivo</span>
                <strong>{formatMoney(session.cashSalesCents)}</strong>
              </div>
            </article>
            <article className="stat-card tone-amber">
              <div className="stat-icon">
                <ArrowDownLeft size={20} />
              </div>
              <div>
                <span>Ingresos / retiros</span>
                <strong>{formatMoney(movementsTotal)}</strong>
              </div>
            </article>
            <article className="stat-card tone-rose">
              <div className="stat-icon">
                <Wallet size={20} />
              </div>
              <div>
                <span>Efectivo esperado</span>
                <strong>{formatMoney(session.expectedLiveCents)}</strong>
              </div>
            </article>
          </div>

          <div className="cash-columns">
            <section className="card">
              <div className="card-header">
                <div>
                  <h2>Resumen del turno</h2>
                  <p>Ventas cobradas y medios de pago.</p>
                </div>
                <ReceiptTextIcon />
              </div>
              <div className="cash-summary">
                <div className="cash-summary-row">
                  <span>Ventas registradas</span>
                  <strong>{session.salesCount}</strong>
                </div>
                <div className="cash-summary-row">
                  <span>Total vendido</span>
                  <strong>{formatMoney(session.salesTotalCents)}</strong>
                </div>
              </div>
              <div className="payment-breakdown">
                {session.payments.length === 0 ? (
                  <p className="cash-empty">Aún no hay ventas en este turno.</p>
                ) : (
                  session.payments.map((payment) => (
                    <div className="payment-breakdown-row" key={payment.method}>
                      <span>{methodLabel(payment.method)}</span>
                      <span className="payment-count">{payment.count} ops.</span>
                      <strong>{formatMoney(payment.amountCents)}</strong>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section className="card">
              <div className="card-header">
                <div>
                  <h2>Movimientos de efectivo</h2>
                  <p>Ingresos y retiros sin venta.</p>
                </div>
                <Clock size={19} className="card-icon" />
              </div>
              <div className="cash-movement-form">
                <div className="doc-toggle" role="group" aria-label="Tipo de movimiento">
                  <button
                    type="button"
                    className={movementType === "IN" ? "active" : ""}
                    onClick={() => setMovementType("IN")}
                  >
                    Ingreso
                  </button>
                  <button
                    type="button"
                    className={movementType === "OUT" ? "active" : ""}
                    onClick={() => setMovementType("OUT")}
                  >
                    Retiro
                  </button>
                </div>
                <div className="money-input">
                  <span>S/</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={movementAmount}
                    placeholder="0.00"
                    onChange={(event) => setMovementAmount(event.target.value)}
                  />
                </div>
                <input
                  type="text"
                  className="cash-reason"
                  value={movementReason}
                  placeholder="Motivo"
                  onChange={(event) => setMovementReason(event.target.value)}
                />
                <button
                  type="button"
                  className="secondary-button"
                  onClick={handleMovement}
                  disabled={busy}
                >
                  Registrar
                </button>
              </div>

              <div className="movement-list">
                {session.movements.length === 0 ? (
                  <p className="cash-empty">Sin movimientos manuales.</p>
                ) : (
                  session.movements.map((movement) => (
                    <div className="movement-row" key={movement.id}>
                      <span
                        className={`movement-icon ${
                          movement.movementType === "IN" ? "in" : "out"
                        }`}
                      >
                        {movement.movementType === "IN" ? (
                          <ArrowDownLeft size={15} />
                        ) : (
                          <ArrowUpRight size={15} />
                        )}
                      </span>
                      <div className="movement-copy">
                        <strong>
                          {movement.movementType === "IN" ? "Ingreso" : "Retiro"}
                        </strong>
                        <span>
                          {formatDate(movement.createdAt)}
                          {movement.reason ? ` · ${movement.reason}` : ""}
                        </span>
                      </div>
                      <span
                        className={`movement-amount ${
                          movement.movementType === "IN" ? "in" : "out"
                        }`}
                      >
                        {movement.movementType === "IN" ? "+" : "−"}
                        {formatMoney(movement.amountCents)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>

          <section className="card cash-close-card">
            <div className="card-header">
              <div>
                <h2>Cierre de caja y arqueo</h2>
                <p>Cuenta tu efectivo y tu Yape real; el sistema los compara con lo esperado e indica sobrante o faltante.</p>
              </div>
              <Lock size={19} className="card-icon" />
            </div>
            <div className="cash-close-body">
              <div className="cash-close-info">
                <div>
                  <span>Efectivo esperado</span>
                  <strong>{formatMoney(expectedLive)}</strong>
                </div>
                <div>
                  <span>Diferencia proyectada</span>
                  <strong
                    className={
                      projectedDifference === 0
                        ? ""
                        : projectedDifference > 0
                          ? "text-green"
                          : "text-rose"
                    }
                  >
                    {formatMoney(projectedDifference)}
                  </strong>
                  <small className="close-diff-label">
                    {projectedDifference > 0 ? "Sobrante" : projectedDifference < 0 ? "Faltante" : "Exacto"}
                  </small>
                </div>
                <div>
                  <span>Yape esperado (sistema)</span>
                  <strong>{formatMoney(yapeExpected)}</strong>
                </div>
                <div>
                  <span>Diferencia Yape proyectada</span>
                  <strong
                    className={
                      projectedYapeDifference === 0
                        ? ""
                        : projectedYapeDifference > 0
                          ? "text-green"
                          : "text-rose"
                    }
                  >
                    {formatMoney(projectedYapeDifference)}
                  </strong>
                  <small className="close-diff-label">
                    {projectedYapeDifference > 0 ? "Sobrante" : projectedYapeDifference < 0 ? "Faltante" : "Exacto"}
                  </small>
                </div>
              </div>
              <div className="cash-close-form">
                <label className="field">
                  <span>Efectivo contado</span>
                  <div className="money-input">
                    <span>S/</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={countedInput}
                      onChange={(event) => {
                        setCountedInput(event.target.value);
                        // Editar a mano invalida el desglose por denominaciones
                        // para que la nota del reporte nunca contradiga el total.
                        setDenomCounts({});
                      }}
                      disabled={!showClose}
                    />
                  </div>
                </label>
                <label className="field">
                  <span>Yape contado (según tu app)</span>
                  <div className="money-input">
                    <span>S/</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={countedYapeInput}
                      onChange={(event) => setCountedYapeInput(event.target.value)}
                      disabled={!showClose}
                    />
                  </div>
                </label>
                {showClose ? (
                  <div className="denom-panel">
                    <div className="denom-panel-head">
                      <strong>Conteo por denominaciones</strong>
                      <span>
                        Total contado: <strong>{formatMoney(denomTotalCents)}</strong>
                      </span>
                    </div>
                    <p className="field-hint">
                      Escribe cuántos billetes/monedas de cada valor tienes en el cajón; el total llena
                      automáticamente el «Efectivo contado».
                    </p>
                    <div className="denom-grid">
                      {DENOMINATIONS.map((denom) => (
                        <label className="field" key={denom.cents}>
                          <span>S/ {denom.label}</span>
                          <input
                            type="text"
                            inputMode="numeric"
                            value={denomCounts[denom.cents] ?? ""}
                            placeholder="0"
                            onChange={(e) => handleDenomChange(denom.cents, e.target.value)}
                            aria-label={`Cantidad de billetes o monedas de ${denom.label} soles`}
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                ) : null}
                <label className="field">
                  <span>Nota de cierre (opcional)</span>
                  <input
                    type="text"
                    value={closeNotes}
                    onChange={(event) => setCloseNotes(event.target.value)}
                    placeholder="Observaciones del arqueo"
                    disabled={!showClose}
                  />
                </label>
                {showClose ? (
                  <div className="cash-close-actions">
                    <button
                      type="button"
                      className="primary-button"
                      onClick={handleClose}
                      disabled={busy}
                    >
                      <CheckCircle2 size={17} />
                      {busy ? "Cerrando…" : "Confirmar cierre"}
                    </button>
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => setShowClose(false)}
                      disabled={busy}
                    >
                      Cancelar
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => setShowClose(true)}
                  >
                    <Lock size={17} />
                    Cerrar caja
                  </button>
                )}
              </div>
            </div>

            <div className="cash-expense-box">
              <div>
                <h3>Gasto del minimarket o retiro del dueño</h3>
                <p className="field-hint">
                  Si durante el turno hubo un gasto para la tienda o un retiro del dueño, anótalo aquí:
                  baja el efectivo esperado y queda detallado en el reporte de cierre.
                </p>
              </div>
              <div className="cash-expense-form">
                <label className="field">
                  <span>Tipo</span>
                  <select value={expenseType} onChange={(e) => setExpenseType(e.target.value as typeof expenseType)}>
                    <option value="GASTO">Gasto del minimarket</option>
                    <option value="RETIRO_DUENO">Retiro del dueño</option>
                    <option value="OTRO">Otro retiro</option>
                  </select>
                </label>
                <label className="field grow">
                  <span>Descripción</span>
                  <input
                    type="text"
                    value={expenseDescription}
                    onChange={(e) => setExpenseDescription(e.target.value)}
                    placeholder="Ej. compra de bolsas, pago de luz…"
                  />
                </label>
                <label className="field">
                  <span>Monto (S/)</span>
                  <div className="money-input">
                    <span>S/</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={expenseAmount}
                      onChange={(e) => setExpenseAmount(e.target.value)}
                      placeholder="0.00"
                    />
                  </div>
                </label>
                <button type="button" className="secondary-button" disabled={busy} onClick={handleExpense}>
                  <ArrowUpRight size={16} /> Anotar gasto
                </button>
              </div>
            </div>
          </section>
        </>
      ) : null}

      {reportDetail ? (
        <CloseReport detail={reportDetail} onPrint={() => window.print()} />
      ) : null}
      {reportDetail ? (
        <div className="close-report-print-area">
          <CloseReportPrint detail={reportDetail} />
        </div>
      ) : null}

      <section className="table-card">
        <div className="card-header">
          <div>
            <h2>Historial de cajas</h2>
            <p>Últimos turnos registrados.</p>
          </div>
          <Clock size={19} className="card-icon" />
        </div>
        <div className="table-wrap">
          <table className="data-table cash-history-table">
            <thead>
              <tr>
                <th>Apertura</th>
                <th>Cierre</th>
                <th>Cajero</th>
                <th className="align-right">Ventas</th>
                <th className="align-right">Inicial</th>
                <th className="align-right">Esperado</th>
                <th className="align-right">Contado</th>
                <th className="align-right">Diferencia</th>
                <th>Estado</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {history.map((row) => (
                <tr key={row.id}>
                  <td>{formatDate(row.openedAt)}</td>
                  <td>{row.closedAt ? formatDate(row.closedAt) : "—"}</td>
                  <td>{row.cashier ?? "—"}</td>
                  <td className="align-right">{row.salesCount}</td>
                  <td className="align-right">{formatMoney(row.openingCents)}</td>
                  <td className="align-right">{formatMoney(row.expectedCents)}</td>
                  <td className="align-right">
                    {row.status === "CLOSED" ? formatMoney(row.countedCents) : "—"}
                  </td>
                  <td
                    className={`align-right ${
                      row.differenceCents === 0
                        ? ""
                        : row.differenceCents > 0
                          ? "text-green"
                          : "text-rose"
                    }`}
                  >
                    {row.status === "CLOSED" ? (
                      row.differenceCents === 0 ? (
                        "Exacto"
                      ) : row.differenceCents > 0 ? (
                        <>Sobrante {formatMoney(row.differenceCents)}</>
                      ) : (
                        <>Faltante {formatMoney(-row.differenceCents)}</>
                      )
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    <span
                      className={`badge ${
                        row.status === "OPEN" ? "badge-teal" : "badge-slate"
                      }`}
                    >
                      {row.status === "OPEN" ? "Abierta" : "Cerrada"}
                    </span>
                  </td>
                  <td className="align-right">
                    {row.status === "CLOSED" ? (
                      <button
                        type="button"
                        className="ghost-button tiny"
                        onClick={() => handleViewReport(row.id)}
                      >
                        Ver reporte
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {!loading && history.length === 0 ? (
                <tr>
                  <td colSpan={10}>
                    <div className="empty-state compact">
                      <Wallet size={26} />
                      <strong>Sin turnos registrados</strong>
                      <p>Abre una caja para empezar el primer turno.</p>
                    </div>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function ReceiptTextIcon() {
  return <Banknote size={19} className="card-icon" />;
}

function diffText(cents: number): string {
  if (cents > 0) return `Sobrante ${formatMoney(cents)}`;
  if (cents < 0) return `Faltante ${formatMoney(-cents)}`;
  return "Exacto";
}

function DiffBadge({ cents }: { cents: number }) {
  const cls = cents > 0 ? "badge-teal" : cents < 0 ? "badge-red" : "badge-slate";
  return <span className={`badge ${cls}`}>{diffText(cents)}</span>;
}

function CloseReport({
  detail,
  onPrint,
}: {
  detail: CashSessionDetail;
  onPrint: () => void;
}) {
  const expenses = detail.movements.filter((m) => m.movementType === "OUT");
  const incomes = detail.movements.filter((m) => m.movementType === "IN");
  const others = detail.payments.filter(
    (p) => p.method !== "EFECTIVO" && p.method !== "YAPE",
  );
  const isClosed = detail.status === "CLOSED";

  return (
    <section className="card close-report-card">
      <div className="card-header">
        <div>
          <h2>Reporte de cierre de caja</h2>
          <p>
            {detail.cashier ? `Cajero: ${detail.cashier} · ` : ""}
            Apertura {formatDate(detail.openedAt)}
            {detail.closedAt ? ` · Cierre ${formatDate(detail.closedAt)}` : " · En curso"}
          </p>
        </div>
        <button type="button" className="secondary-button" onClick={onPrint}>
          <Printer size={16} /> Imprimir reporte
        </button>
      </div>

      <div className="close-report-grid">
        <div className="close-report-block">
          <h3>Efectivo: sistema vs. real</h3>
          <ReportLine label="Efectivo inicial" value={formatMoney(detail.openingCents)} />
          <ReportLine label="Ventas en efectivo (sistema)" value={`+ ${formatMoney(detail.cashSalesCents)}`} />
          <ReportLine label="Ingresos registrados" value={`+ ${formatMoney(detail.cashInCents)}`} />
          <ReportLine label="Gastos y retiros" value={`− ${formatMoney(detail.cashOutCents)}`} />
          <ReportLine strong label="Efectivo esperado (sistema)" value={formatMoney(detail.expectedLiveCents)} />
          {isClosed ? (
            <>
              <ReportLine strong label="Efectivo contado (real)" value={formatMoney(detail.countedCents)} />
              <div className="close-report-diff-row">
                <span>Diferencia de efectivo</span>
                <DiffBadge cents={detail.differenceCents} />
              </div>
            </>
          ) : null}
        </div>

        <div className="close-report-block">
          <h3>Yape: sistema vs. real</h3>
          <ReportLine label="Yape esperado (sistema)" value={formatMoney(detail.yapeSalesCents)} />
          {isClosed ? (
            <>
              <ReportLine strong label="Yape contado (app)" value={formatMoney(detail.countedYapeCents)} />
              <div className="close-report-diff-row">
                <span>Diferencia de Yape</span>
                <DiffBadge cents={detail.yapeDifferenceCents} />
              </div>
            </>
          ) : (
            <p className="field-hint">El arqueo de Yape se registra al cerrar la caja.</p>
          )}
          <h3 className="close-report-sub">Otros medios (sistema)</h3>
          {others.length === 0 ? (
            <p className="cash-empty">Sin otros medios en este turno.</p>
          ) : (
            others.map((payment) => (
              <ReportLine
                key={payment.method}
                label={`${methodLabel(payment.method)} · ${payment.count} ops.`}
                value={formatMoney(payment.amountCents)}
              />
            ))
          )}
          <ReportLine
            strong
            label="Total vendido (sistema)"
            value={`${formatMoney(detail.salesTotalCents)} · ${detail.salesCount} ventas`}
          />
        </div>
      </div>

      {expenses.length > 0 || incomes.length > 0 ? (
        <div className="close-report-expenses">
          <h3>Gastos, retiros e ingresos del turno</h3>
          {incomes.map((movement) => (
            <ReportLine
              key={movement.id}
              label={`Ingreso ${formatDate(movement.createdAt)}${movement.reason ? ` — ${movement.reason}` : ""}`}
              value={`+ ${formatMoney(movement.amountCents)}`}
            />
          ))}
          {expenses.map((movement) => (
            <ReportLine
              key={movement.id}
              label={`${movement.reason ?? "Retiro"} · ${formatDate(movement.createdAt)}`}
              value={`− ${formatMoney(movement.amountCents)}`}
            />
          ))}
        </div>
      ) : (
        <p className="field-hint">Sin gastos ni retiros anotados en este turno.</p>
      )}

      {detail.notes ? <p className="field-hint">Nota de cierre: {detail.notes}</p> : null}
    </section>
  );
}

function ReportLine({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`close-report-line${strong ? " strong" : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function CloseReportPrint({ detail }: { detail: CashSessionDetail }) {
  const expenses = detail.movements.filter((m) => m.movementType === "OUT");
  const incomes = detail.movements.filter((m) => m.movementType === "IN");
  const others = detail.payments.filter(
    (p) => p.method !== "EFECTIVO" && p.method !== "YAPE",
  );
  return (
    <div className="close-report-paper">
      <h1>Fabamarket — Reporte de cierre de caja</h1>
      <p>
        Cajero: {detail.cashier ?? "—"} · Apertura: {formatDate(detail.openedAt)} · Cierre:{" "}
        {detail.closedAt ? formatDate(detail.closedAt) : "En curso"}
      </p>
      <h2>Efectivo</h2>
      <PrintLine label="Efectivo inicial" value={formatMoney(detail.openingCents)} />
      <PrintLine label="Ventas en efectivo (sistema)" value={`+ ${formatMoney(detail.cashSalesCents)}`} />
      <PrintLine label="Ingresos registrados" value={`+ ${formatMoney(detail.cashInCents)}`} />
      <PrintLine label="Gastos y retiros" value={`− ${formatMoney(detail.cashOutCents)}`} />
      <PrintLine label="Efectivo esperado (sistema)" value={formatMoney(detail.expectedLiveCents)} strong />
      <PrintLine label="Efectivo contado (real)" value={formatMoney(detail.countedCents)} strong />
      <PrintLine label="Diferencia de efectivo" value={diffText(detail.differenceCents)} strong />
      <h2>Yape</h2>
      <PrintLine label="Yape esperado (sistema)" value={formatMoney(detail.yapeSalesCents)} />
      <PrintLine label="Yape contado (app)" value={formatMoney(detail.countedYapeCents)} strong />
      <PrintLine label="Diferencia de Yape" value={diffText(detail.yapeDifferenceCents)} strong />
      <h2>Otros medios y totales</h2>
      {others.map((payment) => (
        <PrintLine
          key={payment.method}
          label={`${methodLabel(payment.method)} · ${payment.count} ops.`}
          value={formatMoney(payment.amountCents)}
        />
      ))}
      <PrintLine
        label="Total vendido (sistema)"
        value={`${formatMoney(detail.salesTotalCents)} · ${detail.salesCount} ventas`}
        strong
      />
      {incomes.length > 0 || expenses.length > 0 ? (
        <>
          <h2>Gastos, retiros e ingresos</h2>
          {incomes.map((movement) => (
            <PrintLine
              key={movement.id}
              label={`Ingreso ${formatDate(movement.createdAt)}${movement.reason ? ` — ${movement.reason}` : ""}`}
              value={`+ ${formatMoney(movement.amountCents)}`}
            />
          ))}
          {expenses.map((movement) => (
            <PrintLine
              key={movement.id}
              label={`${movement.reason ?? "Retiro"} · ${formatDate(movement.createdAt)}`}
              value={`− ${formatMoney(movement.amountCents)}`}
            />
          ))}
        </>
      ) : null}
      {detail.notes ? <p>Nota de cierre: {detail.notes}</p> : null}
    </div>
  );
}

function PrintLine({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`close-print-line${strong ? " strong" : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
