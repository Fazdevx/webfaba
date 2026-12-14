import type { PageKey, UserInfo } from "./types";

/**
 * Permisos mínimos por vista (al menos uno de la lista).
 * Configuración queda siempre accesible para la contraseña/PIN propios;
 * sus secciones internas se filtran en la propia página.
 */
export const PAGE_PERMISSIONS: Record<PageKey, string[]> = {
  dashboard: ["reports.view"],
  products: ["inventory.manage"],
  inventory: ["inventory.manage", "reports.view"],
  myInventory: ["inventory.manage", "reports.view", "sales.create"],
  import: ["inventory.manage"],
  pos: ["sales.create"],
  sales: ["sales.create"],
  purchases: ["purchases.manage"],
  customers: ["sales.create"],
  // La vista de Caja (arqueo/cierre) es solo de Dueño/Administrador: el
  // cajero abre la caja desde el POS, pero el cierre lo hace un supervisor
  // (puede ingresar su PIN desde el botón «Ir a caja» del POS).
  cash: ["settings.manage"],
  reports: ["reports.view"],
  settings: [],
};

export function canViewPage(user: UserInfo, page: PageKey): boolean {
  const required = PAGE_PERMISSIONS[page];
  if (required.length === 0) return true;
  return required.some((permission) => user.permissions.includes(permission));
}

export function defaultPageFor(user: UserInfo): PageKey {
  if (user.mustChangePassword) return "settings";
  return canViewPage(user, "dashboard") ? "dashboard" : "pos";
}
