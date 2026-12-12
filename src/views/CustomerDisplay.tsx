import { useEffect, useState } from "react";
import { ReceiptText, Smartphone, Store } from "lucide-react";
import { getYapeQr, getSettings } from "../api";
import { formatMoney, formatQty } from "../format";
import { CUSTOMER_DISPLAY_KEY } from "../customerDisplayStore";

type DisplayLine = { name: string; qtyMilli: number; priceCents: number };
type DisplayState = { lines: DisplayLine[]; totalCents: number; subtotalCents: number; taxCents: number };

const EMPTY: DisplayState = { lines: [], totalCents: 0, subtotalCents: 0, taxCents: 0 };

function readDisplay(): DisplayState {
  try {
    const raw = window.localStorage.getItem(CUSTOMER_DISPLAY_KEY);
    if (!raw) return EMPTY;
    const parsed = JSON.parse(raw) as DisplayState;
    return {
      lines: Array.isArray(parsed.lines) ? parsed.lines : [],
      totalCents: Number(parsed.totalCents ?? 0),
      subtotalCents: Number(parsed.subtotalCents ?? 0),
      taxCents: Number(parsed.taxCents ?? 0),
    };
  } catch {
    return EMPTY;
  }
}

/** Pantalla de cliente: se abre en una segunda ventana (App con ?customer=1). */
export function CustomerDisplay() {
  const [display, setDisplay] = useState<DisplayState>(() => readDisplay());
  const [yapeQr, setYapeQr] = useState<string | null>(null);
  const [yapePhone, setYapePhone] = useState("");

  useEffect(() => {
    getYapeQr()
      .then(setYapeQr)
      .catch(() => undefined);
    getSettings()
      .then((entries) => {
        const phone = entries.find((e) => e.key === "yape.phone")?.value ?? "";
        setYapePhone(phone.trim());
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setDisplay(readDisplay()), 400);
    const onStorage = (event: StorageEvent) => {
      if (event.key === CUSTOMER_DISPLAY_KEY) setDisplay(readDisplay());
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return (
    <div className="customer-display">
      <header className="customer-display-head">
        <div className="brand-mark large">
          <Store size={26} strokeWidth={2.2} />
        </div>
        <div>
          <h1>Fabamarket</h1>
          <span>Tu compra</span>
        </div>
      </header>

      <div className="customer-display-main">
        <div className="customer-display-lines">
        {display.lines.length === 0 ? (
          <div className="customer-display-empty">
            <ReceiptText size={42} />
            <strong>Esperando productos…</strong>
            <p>El detalle de tu compra aparecerá aquí en cuanto el cajero escanee el primer producto.</p>
          </div>
        ) : (
          display.lines.map((line, index) => (
            <div className="customer-display-line" key={`${line.name}-${index}`}>
              <div>
                <strong>{line.name}</strong>
                <span>
                  {formatQty(line.qtyMilli)} × {formatMoney(line.priceCents)}
                </span>
              </div>
              <strong>{formatMoney(Math.round((line.priceCents * line.qtyMilli) / 1000))}</strong>
            </div>
          ))
        )}
        </div>

        <aside className="customer-yape-card">
          <h2><Smartphone size={20} /> Paga con Yape</h2>
          {yapeQr ? (
            <img src={yapeQr} alt="Código QR de Yape para pagar" className="customer-yape-qr" />
          ) : (
            <div className="customer-yape-missing">
              <Smartphone size={34} />
              <span>QR de Yape no configurado todavía.</span>
            </div>
          )}
          <span className="customer-yape-label">Monto a pagar</span>
          <strong className="customer-yape-amount">{formatMoney(display.totalCents)}</strong>
          <p>
            Escanea el QR con tu app Yape y confirma el monto exacto.
            {yapePhone ? ` También puedes yapear al ${yapePhone}.` : ""}
          </p>
        </aside>
      </div>

      <footer className="customer-display-foot">
        <div><span>Subtotal</span><strong>{formatMoney(display.subtotalCents)}</strong></div>
        <div><span>IGV</span><strong>{formatMoney(display.taxCents)}</strong></div>
        <div className="customer-display-total">
          <span>Total</span>
          <strong>{formatMoney(display.totalCents)}</strong>
        </div>
      </footer>
    </div>
  );
}
