import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Ban,
  ChevronLeft,
  ChevronRight,
  Eye,
  Printer,
  ReceiptText,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { TicketPrint } from "../components/TicketPrint";
import { cancelSale, getSaleDetail, listSales } from "../api";
import { formatDate, formatMoney, formatQty } from "../format";
import type { PageKey, SaleDetail, SalePage, UserInfo } from "../types";

type SalesProps = {
  onNavigate: (page: PageKey) => void;
  refreshKey: number;
  user: UserInfo;
};

const PAGE_SIZE = 30;

const METHOD_LABELS: Record<string, string> = {
  EFECTIVO: "Efectivo",
  YAPE: "Yape",
  PLIN: "Plin",
  TARJETA: "Tarjeta",
  TRANSFERENCIA: "Transferencia",
};

export function Sales({ onNavigate, refreshKey, user }: SalesProps) {
  const canVoid = user.permissions.includes("sales.void");
  const [supervisorPin, setSupervisorPin] = useState("");
  const [scope, setScope] = useState<"today" | "all">("today");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<SalePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [detail, setDetail] = useState<SaleDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [showCancel, setShowCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setOffset(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    listSales({
      scope,
      status,
      query: debouncedSearch,
      limit: PAGE_SIZE,
      offset,
    })
      .then((result) => {
        if (!cancelled) setPage(result);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, status, debouncedSearch, offset, refreshKey, reloadToken]);

  const openDetail = useCallback((saleId: string) => {
    setDetailLoading(true);
    setError(null);
    setShowCancel(false);
    setCancelReason("");
    getSaleDetail(saleId)
      .then((result) => setDetail(result))
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      )
      .finally(() => setDetailLoading(false));
  }, []);

  function closeDetail() {
    setDetail(null);
    setShowCancel(false);
    setCancelReason("");
  }

  function handleCancel() {
    if (!detail) return;
    if (!cancelReason.trim()) {
      setError("Indica el motivo de la anulación.");
      return;
    }
    setCancelling(true);
    setError(null);
    cancelSale(detail.id, cancelReason.trim(), canVoid ? undefined : supervisorPin)
      .then((updated) => {
        setDetail(updated);
        setShowCancel(false);
        setCancelReason("");
        setSupervisorPin("");
        setReloadToken((value) => value + 1);
      })
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      )
      .finally(() => setCancelling(false));
  }

  const items = page?.items ?? [];
  const total = page?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;

  return (
    <div className="page-stack">
      <section className="toolbar-card">
        <div className="search-box">
          <Search size={18} />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar por número de comprobante…"
            aria-label="Buscar ventas"
          />
        </div>
        <div className="toolbar-actions">
          <div className="doc-toggle" role="group" aria-label="Período">
            <button
              type="button"
              className={scope === "today" ? "active" : ""}
              onClick={() => {
                setScope("today");
                setOffset(0);
              }}
            >
              Hoy
            </button>
            <button
              type="button"
              className={scope === "all" ? "active" : ""}
              onClick={() => {
                setScope("all");
                setOffset(0);
              }}
            >
              Todas
            </button>
          </div>
          <div className="doc-toggle" role="group" aria-label="Estado">
            <button
              type="button"
              className={status === "" ? "active" : ""}
              onClick={() => {
                setStatus("");
                setOffset(0);
              }}
            >
              Todas
            </button>
            <button
              type="button"
              className={status === "COMPLETED" ? "active" : ""}
              onClick={() => {
                setStatus("COMPLETED");
                setOffset(0);
              }}
            >
              Completadas
            </button>
            <button
              type="button"
              className={status === "CANCELLED" ? "active" : ""}
              onClick={() => {
                setStatus("CANCELLED");
                setOffset(0);
              }}
            >
              Anuladas
            </button>
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={() => setReloadToken((value) => value + 1)}
            disabled={loading}
          >
            <RefreshCw size={16} className={loading ? "spin" : ""} />
            Actualizar
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => onNavigate("pos")}
          >
            <ReceiptText size={16} />
            Nueva venta
          </button>
        </div>
      </section>

      {error ? (
        <div className="inline-alert">
          <AlertTriangle size={16} />
          <span>{error}</span>
        </div>
      ) : null}

      <section className="table-card">
        <div className="table-wrap">
          <table className="data-table sales-table">
            <thead>
              <tr>
                <th>Comprobante</th>
                <th>Fecha</th>
                <th>Cajero</th>
                <th className="align-right">Ítems</th>
                <th>Pago</th>
                <th className="align-right">Total</th>
                <th>Estado</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.id}>
                  <td>
                    <div className="code-cell">
                      <strong>{row.number}</strong>
                      <small>{row.docType}</small>
                    </div>
                  </td>
                  <td>{formatDate(row.createdAt)}</td>
                  <td>{row.cashier ?? "—"}</td>
                  <td className="align-right">{row.itemCount}</td>
                  <td className="muted-cell">
                    {formatMethods(row.methods)}
                  </td>
                  <td className="align-right strong-cell">
                    {formatMoney(row.totalCents)}
                  </td>
                  <td>
                    <StatusBadge status={row.status} />
                  </td>
                  <td className="align-right">
                    <button
                      type="button"
                      className="ghost-button tiny"
                      onClick={() => openDetail(row.id)}
                    >
                      <Eye size={15} />
                      Ver
                    </button>
                  </td>
                </tr>
              ))}
              {!loading && items.length === 0 ? (
                <tr>
                  <td colSpan={8}>
                    <div className="empty-state compact">
                      <ReceiptText size={28} />
                      <strong>Sin ventas registradas</strong>
                      <p>
                        {scope === "today"
                          ? "Aún no hay ventas hoy. Registra la primera desde el punto de venta."
                          : "No hay ventas que coincidan con el filtro."}
                      </p>
                    </div>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div className="table-footer">
          <span>
            {total} ventas · página {currentPage} de {totalPages}
          </span>
          <div className="pagination">
            <button
              type="button"
              className="icon-button"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              className="icon-button"
              disabled={offset + PAGE_SIZE >= total}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      </section>

      {detail ? (
        <div className="ticket-print-area">
          <TicketPrint detail={detail} />
        </div>
      ) : null}

      {detail || detailLoading ? (
        <div className="modal-backdrop" role="presentation">
          <div
            className="modal sale-detail-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Detalle de venta"
          >
            <button
              type="button"
              className="modal-close"
              onClick={closeDetail}
              aria-label="Cerrar"
            >
              <X size={18} />
            </button>

            {detailLoading && !detail ? (
              <div className="sale-detail-loading">Cargando venta…</div>
            ) : detail ? (
              <>
                <div className="sale-detail-head">
                  <div>
                    <span className="badge badge-teal">{detail.docType}</span>
                    <h2>{detail.number}</h2>
                    <p>{formatDate(detail.createdAt)}</p>
                  </div>
                  <StatusBadge status={detail.status} />
                </div>

                {detail.customerName ? (
                  <div className="sale-detail-customer">
                    <span>Cliente</span>
                    <strong>{detail.customerName}</strong>
                  </div>
                ) : null}

                <div className="sale-detail-items">
                  {detail.items.map((item, index) => (
                    <div className="sale-detail-line" key={`${item.description}-${index}`}>
                      <div className="sale-detail-line-copy">
                        <strong>{item.description}</strong>
                        <span>
                          {formatQty(item.qtyMilli)} × {formatMoney(item.unitPriceCents)}
                          {item.discountCents > 0
                            ? ` · desc. ${formatMoney(item.discountCents)}`
                            : ""}
                        </span>
                      </div>
                      <strong>{formatMoney(item.totalCents)}</strong>
                    </div>
                  ))}
                </div>

                <div className="sale-detail-payments">
                  {detail.payments.map((payment, index) => (
                    <div key={`${payment.method}-${index}`}>
                      <span>{METHOD_LABELS[payment.method] ?? payment.method}</span>
                      <strong>{formatMoney(payment.amountCents)}</strong>
                    </div>
                  ))}
                </div>

                <div className="sale-detail-totals">
                  <div>
                    <span>Subtotal</span>
                    <strong>{formatMoney(detail.subtotalCents)}</strong>
                  </div>
                  <div>
                    <span>IGV</span>
                    <strong>{formatMoney(detail.taxCents)}</strong>
                  </div>
                  <div className="sale-detail-total">
                    <span>Total</span>
                    <strong>{formatMoney(detail.totalCents)}</strong>
                  </div>
                </div>

                {detail.status === "CANCELLED" ? (
                  <div className="inline-alert">
                    <Ban size={16} />
                    <span>
                      Anulada el {formatDate(detail.cancelledAt)}
                      {detail.cancelReason ? ` · ${detail.cancelReason}` : ""}
                    </span>
                  </div>
                ) : null}

                {showCancel ? (
                  <div className="sale-cancel-form">
                    <label className="field">
                      <span>Motivo de anulación</span>
                      <input
                        type="text"
                        value={cancelReason}
                        onChange={(event) => setCancelReason(event.target.value)}
                        placeholder="Error de cobro, devolución…"
                      />
                    </label>
                    {!canVoid ? (
                      <label className="field">
                        <span>PIN de supervisor (Dueño o Administrador)</span>
                        <input
                          type="password"
                          inputMode="numeric"
                          value={supervisorPin}
                          onChange={(event) => setSupervisorPin(event.target.value)}
                          placeholder="PIN numérico del supervisor"
                          autoComplete="off"
                        />
                        <small className="field-hint">
                          Tu usuario (Cajero) no puede anular solo: un supervisor autoriza con su PIN y queda
                          registrado en la auditoría.
                        </small>
                      </label>
                    ) : null}
                    <div className="sale-cancel-actions">
                      <button
                        type="button"
                        className="danger-button"
                        onClick={handleCancel}
                        disabled={cancelling}
                      >
                        <Ban size={16} />
                        {cancelling ? "Anulando…" : "Confirmar anulación"}
                      </button>
                      <button
                        type="button"
                        className="ghost-button"
                        onClick={() => setShowCancel(false)}
                        disabled={cancelling}
                      >
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="modal-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => window.print()}
                    >
                      <Printer size={16} />
                      Imprimir ticket
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={closeDetail}
                    >
                      Cerrar
                    </button>
                    {detail.status === "COMPLETED" ? (
                      <button
                        type="button"
                        className="danger-button"
                        onClick={() => setShowCancel(true)}
                      >
                        <Ban size={16} />
                        Anular venta
                      </button>
                    ) : null}
                  </div>
                )}
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  if (status === "COMPLETED") {
    return <span className="badge badge-teal">Completada</span>;
  }
  if (status === "CANCELLED") {
    return <span className="badge badge-red">Anulada</span>;
  }
  return <span className="badge badge-slate">{status}</span>;
}

function formatMethods(methods: string | null) {
  if (!methods) return "—";
  return methods
    .split(",")
    .map((method) => METHOD_LABELS[method] ?? method)
    .join(" + ");
}
