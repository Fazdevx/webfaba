import {
  BarChart3,
  Boxes,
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
} from "lucide-react";
import type { PageKey, UserInfo } from "../types";
import { canViewPage } from "../permissions";

type SidebarProps = {
  active: PageKey;
  onNavigate: (page: PageKey) => void;
  reviewCount: number;
  user: UserInfo;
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

export function Sidebar({ active, onNavigate, reviewCount, user }: SidebarProps) {
  // Las secciones sin permiso no se muestran para este usuario (el PIN de
  // supervisor se pide desde los accesos disponibles, p. ej. «Ir a caja»).
  const visibleSections = sections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => canViewPage(user, item.key)),
    }))
    .filter((section) => section.items.length > 0);
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">
          <Store size={20} strokeWidth={2.2} />
        </div>
        <div>
          <strong>Fabamarket</strong>
          <span>POS · Inventario</span>
        </div>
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
                  onClick={() => onNavigate(item.key)}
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
        <div className="footer-chip">
          <Boxes size={15} />
          <span>SQLite offline-first</span>
        </div>
        <div className="footer-chip muted">
          <ReceiptText size={15} />
          <span>v1.0.0 · fases 1–5</span>
        </div>
      </div>
    </aside>
  );
}
