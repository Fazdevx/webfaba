import { useEffect } from "react";
import {
  BarChart3,
  ClipboardCheck,
  ClipboardList,
  FileSpreadsheet,
  HandCoins,
  LayoutDashboard,
  Package,
  ReceiptText,
  ScanBarcode,
  Settings,
  ShoppingCart,
  Store,
  Wallet,
  X,
} from "lucide-react";
import type { PageKey, UserInfo } from "../types";
import { canViewPage } from "../permissions";

type SidebarProps = {
  active: PageKey;
  onNavigate: (page: PageKey) => void;
  reviewCount: number;
  user: UserInfo;
  /** Drawer móvil: abierto/cerrado (en escritorio el sidebar siempre se ve). */
  open?: boolean;
  onClose?: () => void;
};

const sections: Array<{
  label: string;
  items: Array<{
    key: PageKey;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: "review";
  }>;
}> = [
  {
    label: "Operación",
    items: [
      { key: "dashboard", label: "Resumen", icon: LayoutDashboard },
      { key: "pos", label: "Punto de venta", icon: ScanBarcode },
      { key: "sales", label: "Ventas", icon: ReceiptText },
      { key: "products", label: "Productos", icon: Package, badge: "review" },
      { key: "inventory", label: "Inventario", icon: ClipboardList },
      { key: "myInventory", label: "Mi inventario diario", icon: ClipboardCheck },
      { key: "purchases", label: "Compras", icon: ShoppingCart },
      { key: "customers", label: "Clientes · fiado", icon: HandCoins },
      { key: "cash", label: "Caja", icon: Wallet },
    ],
  },
  {
    label: "Análisis",
    items: [
      { key: "reports", label: "Reportes", icon: BarChart3 },
      { key: "import", label: "Importar datos", icon: FileSpreadsheet },
    ],
  },
  {
    label: "Sistema",
    items: [
      { key: "settings", label: "Configuración", icon: Settings },
    ],
  },
];

export function Sidebar({ active, onNavigate, reviewCount, user, open = false, onClose }: SidebarProps) {
  // En móvil el drawer bloquea el scroll del fondo y se cierra con Escape.
  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose?.();
    }
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
  // Las secciones sin permiso no se muestran para este usuario (el PIN de
  // supervisor se pide desde los accesos disponibles, p. ej. «Ir a caja»).
  const visibleSections = sections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => canViewPage(user, item.key)),
    }))
    .filter((section) => section.items.length > 0);
  return (
    <>
      {open ? (
        <div className="sidebar-backdrop" onClick={onClose} aria-hidden="true" />
      ) : null}
      <aside className={`sidebar${open ? " open" : ""}`}>
        <div className="brand">
          <div className="brand-mark">
            <Store size={20} strokeWidth={2.2} />
          </div>
          <div>
            <strong>Fabamarket</strong>
          </div>
          <button
            type="button"
            className="icon-button sidebar-close"
            onClick={onClose}
            aria-label="Cerrar menú"
            title="Cerrar menú"
          >
            <X size={18} />
          </button>
        </div>

      <nav className="sidebar-nav" aria-label="Navegación principal">
        {visibleSections.map((section) => (
          <div className="nav-section" key={section.label}>
            <span className="nav-label">{section.label}</span>
            {section.items.map((item) => {
              const Icon = item.icon;
              const isActive = active === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  className={`nav-item${isActive ? " active" : ""}`}
                  onClick={() => {
                    onNavigate(item.key);
                    onClose?.();
                  }}
                  title={item.label}
                >
                  <Icon size={18} strokeWidth={2} />
                  <span>{item.label}</span>
                  {item.badge === "review" && reviewCount > 0 ? (
                    <span className="nav-badge">{reviewCount}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

        <div className="sidebar-footer">
          <span className="sidebar-version">v1.0</span>
        </div>
      </aside>
    </>
  );
}
