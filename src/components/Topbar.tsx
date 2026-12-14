import { CalendarDays, LogOut, Menu, Plus } from "lucide-react";
import type { PageKey, UserInfo } from "../types";

type TopbarProps = {
  page: PageKey;
  onNavigate: (page: PageKey) => void;
  user: UserInfo;
  onLogout: () => void;
  /** Abre el sidebar deslizable (solo visible en móvil). */
  onMenuClick?: () => void;
};

const ROLE_LABELS: Record<string, string> = {
  OWNER: "Dueño",
  ADMIN: "Administrador",
  CASHIER: "Cajero",
};

const titles: Record<PageKey, { title: string; subtitle: string }> = {
  dashboard: {
    title: "Resumen del negocio",
    subtitle: "Estado del catálogo, inventario y operación de hoy.",
  },
  products: {
    title: "Productos e inventario",
    subtitle: "Catálogo, códigos de barras, precios, costos y stock por unidad.",
  },
  inventory: {
    title: "Inventario",
    subtitle: "Stock valorizado, conteo físico e inventario diario generado.",
  },
  myInventory: {
    title: "Mi inventario diario",
    subtitle: "Productos asignados para contar hoy, por categoría.",
  },
  import: {
    title: "Importar datos",
    subtitle: "Carga masiva del catálogo desde Excel con validación previa.",
  },
  pos: {
    title: "Punto de venta",
    subtitle: "Cobro rápido con lector de código de barras y venta por presentación.",
  },
  sales: {
    title: "Ventas",
    subtitle: "Comprobantes emitidos, detalle de cobro y anulaciones del turno.",
  },
  purchases: {
    title: "Compras y proveedores",
    subtitle: "Borradores de compra, facturas de proveedor y actualización de costos.",
  },
  customers: {
    title: "Clientes y fiado",
    subtitle: "Saldos por cobrar, límites de crédito y pagos de clientes.",
  },
  cash: {
    title: "Caja",
    subtitle: "Apertura, movimientos, arqueo y cierre por turno.",
  },
  reports: {
    title: "Reportes",
    subtitle: "Ventas, márgenes, rotación, inventario y resultados del negocio.",
  },
  settings: {
    title: "Configuración",
    subtitle: "Empresa, impuestos, usuarios, impresoras y respaldos.",
  },
};

function initialsOf(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "—";
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase();
}

export function Topbar({ page, onNavigate, user, onLogout, onMenuClick }: TopbarProps) {
  const { title, subtitle } = titles[page];
  const today = new Intl.DateTimeFormat("es-PE", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date());

  return (
    <header className="topbar">
      <button
        type="button"
        className="icon-button topbar-menu-btn"
        onClick={onMenuClick}
        aria-label="Abrir menú"
        title="Menú"
      >
        <Menu size={20} />
      </button>
      <div className="topbar-title">
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>

      <div className="topbar-actions">
        <div className="date-chip">
          <CalendarDays size={16} />
          <span>{today}</span>
        </div>
        <button
          type="button"
          className="primary-button compact"
          onClick={() => onNavigate("pos")}
        >
          <Plus size={17} />
          <span className="new-sale-label">Nueva venta</span>
        </button>
        <div className="user-chip" title={`Sesión de ${user.fullName}`}>
          <div className="avatar" aria-hidden="true">{initialsOf(user.fullName)}</div>
          <div>
            <strong>{user.fullName}</strong>
            <span>{user.roles.map((role) => ROLE_LABELS[role] ?? role).join(", ") || "Sin rol"}</span>
          </div>
          <button type="button" className="ghost-button tiny" onClick={onLogout} title="Cerrar sesión" aria-label="Cerrar sesión">
            <LogOut size={15} />
          </button>
        </div>
      </div>
    </header>
  );
}
