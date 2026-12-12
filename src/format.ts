export function formatMoney(cents: number, currency = "PEN") {
  return new Intl.NumberFormat("es-PE", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

export function formatCost(micros: number, currency = "PEN") {
  return new Intl.NumberFormat("es-PE", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(micros / 1_000_000);
}

export function formatQty(milli: number) {
  const value = milli / 1000;
  return new Intl.NumberFormat("es-PE", {
    maximumFractionDigits: 3,
  }).format(value);
}

export function formatPercent(bps: number | null) {
  if (bps === null || Number.isNaN(bps)) return "—";
  return `${(bps / 100).toLocaleString("es-PE", {
    maximumFractionDigits: 1,
  })}%`;
}

export function formatDate(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("es-PE", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatInt(value: number) {
  return new Intl.NumberFormat("es-PE").format(value);
}

export function marginClass(bps: number | null) {
  if (bps === null) return "margin-neutral";
  if (bps < 0) return "margin-negative";
  if (bps < 1500) return "margin-warning";
  return "margin-positive";
}

/** Convierte un monto escrito en soles ("12.50", "12,50", "S/ 12.50") a centavos. */
export function parseMoneyToCents(value: string): number {
  let text = value.replace(/s\//gi, "").trim();
  if (!text) return 0;
  if (text.includes(",") && !text.includes(".")) {
    text = text.replace(",", ".");
  } else {
    text = text.replace(/,/g, "");
  }
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100);
}

/** Convierte un costo escrito en soles a micros (1 sol = 1 000 000 micros). */
export function parseCostToMicros(value: string): number {
  let text = value.replace(/s\//gi, "").trim();
  if (!text) return 0;
  if (text.includes(",") && !text.includes(".")) {
    text = text.replace(",", ".");
  } else {
    text = text.replace(/,/g, "");
  }
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 1_000_000);
}

/** Convierte micros de costo a un texto editable en soles. */
export function microsToInput(micros: number): string {
  return (micros / 1_000_000).toFixed(4).replace(/0+$/, "").replace(/\.$/, ".00");
}

/** Convierte centavos a un texto editable en soles (sin símbolo). */
export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2);
}
