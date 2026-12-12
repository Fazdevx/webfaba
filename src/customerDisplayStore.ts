export const CUSTOMER_DISPLAY_KEY = "fabamarket.customer-display";

export type CustomerDisplayLine = { name: string; qtyMilli: number; priceCents: number };

/** Publica el carrito para la pantalla de cliente (segunda ventana). */
export function publishCustomerDisplay(data: {
  lines: CustomerDisplayLine[];
  totalCents: number;
  subtotalCents: number;
  taxCents: number;
}) {
  try {
    window.localStorage.setItem(CUSTOMER_DISPLAY_KEY, JSON.stringify({ ...data, updatedAt: Date.now() }));
  } catch {
    // Sin almacenamiento (modo navegador restringido): la pantalla cliente no aplica.
  }
}

export function clearCustomerDisplay() {
  publishCustomerDisplay({ lines: [], totalCents: 0, subtotalCents: 0, taxCents: 0 });
}
