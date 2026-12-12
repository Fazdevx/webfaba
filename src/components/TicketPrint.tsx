import { useEffect, useState } from "react";
import { getSettings } from "../api";
import { formatDate, formatMoney, formatQty } from "../format";
import type { SaleDetail } from "../types";

const METHOD_LABELS: Record<string, string> = {
  EFECTIVO: "Efectivo",
  YAPE: "Yape",
  PLIN: "Plin",
  TARJETA: "Tarjeta",
  TRANSFERENCIA: "Transferencia",
  FIADO: "Fiado",
};

/**
 * Vista de ticket térmico (58/80 mm según configuración). Se usa el diálogo
 * de impresión del sistema: la impresora térmica instalada en Windows
 * recibe el formato correcto gracias a `@media print` en styles.css.
 */
export function TicketPrint({ detail }: { detail: SaleDetail }) {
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
  const footer = settings["ticket.footer"] || "¡Gracias por su compra!";
  const legal = settings["company.legal_name"] || "";
  const taxId = settings["company.tax_id"] || "";
  const address = settings["company.address"] || "";
  const phone = settings["company.phone"] || "";

  return (
    <div className="ticket-paper" style={{ width }}>
      <div className="ticket-center">
        <strong className="ticket-title">{header}</strong>
        {legal && legal !== header ? <span>{legal}</span> : null}
        {taxId ? <span>RUC {taxId}</span> : null}
        {address ? <span>{address}</span> : null}
        {phone ? <span>{phone}</span> : null}
      </div>
      <div className="ticket-rule" />
      <div className="ticket-meta">
        <span>{detail.docType} {detail.number}</span>
        <span>{formatDate(detail.createdAt)}</span>
        {detail.customerName ? <span>Cliente: {detail.customerName}</span> : null}
        {detail.customerDoc ? <span>Documento: {detail.customerDoc}</span> : null}
        {detail.cashier ? <span>Cajero: {detail.cashier}</span> : null}
        {detail.status === "CANCELLED" ? <span>*** ANULADA ***</span> : null}
      </div>
      <div className="ticket-rule" />
      <div className="ticket-lines">
        {detail.items.map((item, index) => (
          <div className="ticket-line" key={`${item.description}-${index}`}>
            <span className="ticket-line-desc">{item.description}</span>
            <span>
              {formatQty(item.qtyMilli)} × {formatMoney(item.unitPriceCents)}
              {item.discountCents > 0 ? ` (desc. ${formatMoney(item.discountCents)})` : ""}
            </span>
            <strong>{formatMoney(item.totalCents)}</strong>
          </div>
        ))}
      </div>
      <div className="ticket-rule" />
      <div className="ticket-totals">
        <div><span>Subtotal</span><strong>{formatMoney(detail.subtotalCents)}</strong></div>
        <div><span>IGV</span><strong>{formatMoney(detail.taxCents)}</strong></div>
        <div className="ticket-grand"><span>TOTAL</span><strong>{formatMoney(detail.totalCents)}</strong></div>
        {detail.payments.map((payment, index) => (
          <div key={`${payment.method}-${index}`}>
            <span>{METHOD_LABELS[payment.method] ?? payment.method}</span>
            <strong>{formatMoney(payment.amountCents)}</strong>
          </div>
        ))}
      </div>
      <div className="ticket-rule" />
      <p className="ticket-center ticket-footer-text">{footer}</p>
      {detail.status === "CANCELLED" && detail.cancelReason ? (
        <p className="ticket-center">Motivo: {detail.cancelReason}</p>
      ) : null}
    </div>
  );
}
