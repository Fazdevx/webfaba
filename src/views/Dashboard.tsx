import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CircleDollarSign,
  Database,
  FileSpreadsheet,
  Package,
  PackageSearch,
  RefreshCw,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import { getDashboardStats, listProducts } from "../api";
import type { DashboardStats, PageKey, Product } from "../types";
import { formatDate, formatInt, formatMoney, formatQty } from "../format";
import { StatCard } from "../components/StatCard";

type DashboardProps = {
  onNavigate: (page: PageKey) => void;
  refreshKey: number;
};

export function Dashboard({ onNavigate, refreshKey }: DashboardProps) {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [recent, setRecent] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.all([getDashboardStats(), listProducts("", 8, 0)])
      .then(([nextStats, page]) => {
        if (cancelled) return;
        setStats(nextStats);
        setRecent(page.items);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  if (loading && !stats) {
    return <DashboardSkeleton />;
  }

  if (error) {
    return (
      <div className="error-panel">
        <TriangleAlert size={22} />
        <div>
          <strong>No se pudo cargar el resumen</strong>
          <p>{error}</p>
        </div>
      </div>
    );
  }

  if (!stats) return null;

  const inStock = Math.max(stats.products - stats.outOfStock, 0);
  const stockRatio = stats.products > 0 ? (inStock / stats.products) * 100 : 0;

  return (
    <div className="page-stack">
      {stats.products === 0 ? (
        <section className="onboarding-banner">
          <div className="onboarding-icon">
            <Sparkles size={24} />
          </div>
          <div className="onboarding-copy">
            <strong>Tu catálogo está listo para empezar</strong>
            <p>
              Importa el Excel de productos para cargar códigos de barras, precios,
              costos, stock y presentaciones por paquete.
            </p>
          </div>
          <button
            type="button"
            className="primary-button"
            onClick={() => onNavigate("import")}
          >
            <FileSpreadsheet size={18} />
            Importar Excel
          </button>
        </section>
      ) : null}

      {stats.expiredProducts > 0 ? (
        <div className="inline-alert danger-alert">
          <AlertTriangle size={16} />
          <span>
            Tienes <strong>{formatInt(stats.expiredProducts)} productos vencidos</strong> con stock: revísalos en
            Reportes → Próximos a vencer antes de seguir vendiéndolos.
          </span>
        </div>
      ) : null}
      {stats.expiringProducts > 0 ? (
        <div className="inline-alert">
          <AlertTriangle size={16} />
          <span>
            <strong>{formatInt(stats.expiringProducts)} productos</strong> vencen en los próximos 30 días.
          </span>
        </div>
      ) : null}

      <section className="stats-grid">
        <StatCard
          label="Productos"
          value={formatInt(stats.products)}
          hint={`${formatInt(stats.categories)} categorías · ${formatInt(stats.brands)} marcas`}
          icon={Package}
          tone="teal"
        />
        <StatCard
          label="Valor del inventario"
          value={formatMoney(stats.inventoryValueCents, stats.currency)}
          hint={`${formatQty(stats.stockUnitsMilli)} unidades en stock`}
          icon={CircleDollarSign}
          tone="blue"
        />
        <StatCard
          label="Sin stock"
          value={formatInt(stats.outOfStock)}
          hint="Productos que necesitan reposición"
          icon={PackageSearch}
          tone="amber"
        />
        <StatCard
          label="Por revisar"
          value={formatInt(stats.reviewRequired)}
          hint="Precios, unidades o costos con alerta"
          icon={AlertTriangle}
          tone="rose"
        />
      </section>

      <section className="dashboard-grid">
        <article className="card recent-card">
          <div className="card-header">
            <div>
              <h2>Productos recientes</h2>
              <p>Últimos artículos cargados en el catálogo.</p>
            </div>
            <button
              type="button"
              className="ghost-button"
              onClick={() => onNavigate("products")}
            >
              Ver todos
              <ArrowRight size={16} />
            </button>
          </div>

          {recent.length === 0 ? (
            <div className="empty-state compact">
              <PackageSearch size={28} />
              <strong>Sin productos todavía</strong>
              <p>Importa tu Excel para ver el catálogo aquí.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table compact-table">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th>Código</th>
                    <th className="align-right">Stock</th>
                    <th className="align-right">Precio</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.map((product) => (
                    <tr key={product.id}>
                      <td>
                        <div className="product-cell">
                          <strong>{product.name}</strong>
                          <span>{product.category ?? "Sin categoría"}</span>
                        </div>
                      </td>
                      <td className="mono muted-cell">
                        {product.barcode ?? product.sku}
                      </td>
                      <td className={`align-right ${product.stockMilli <= 0 ? "text-danger" : ""}`}>
                        {formatQty(product.stockMilli)} {product.unit.toLowerCase()}
                      </td>
                      <td className="align-right strong-cell">
                        {formatMoney(product.salePriceCents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </article>

        <div className="side-stack">
          <article className="card">
            <div className="card-header">
              <div>
                <h2>Estado del catálogo</h2>
                <p>Disponibilidad actual del inventario.</p>
              </div>
              <Database size={19} className="card-icon" />
            </div>

            <div className="stock-progress" aria-label={`${stockRatio.toFixed(1)}% con stock`}>
              <div style={{ width: `${stockRatio}%` }} />
            </div>
            <div className="progress-legend">
              <span>
                <i className="dot dot-green" />
                {formatInt(inStock)} con stock
              </span>
              <span>
                <i className="dot dot-amber" />
                {formatInt(stats.outOfStock)} sin stock
              </span>
            </div>

            <div className="mini-metrics">
              <div>
                <span>Con stock</span>
                <strong>{stockRatio.toFixed(1)}%</strong>
              </div>
              <div>
                <span>Stock bajo</span>
                <strong>{formatInt(stats.lowStock)}</strong>
              </div>
              <div>
                <span>Por revisar</span>
                <strong>{formatInt(stats.reviewRequired)}</strong>
              </div>
            </div>
          </article>

          <article className="card">
            <div className="card-header">
              <div>
                <h2>Última importación</h2>
                <p>Historial de carga masiva del catálogo.</p>
              </div>
              <FileSpreadsheet size={19} className="card-icon" />
            </div>

            {stats.lastImport ? (
              <div className="import-summary">
                <div className="import-file">
                  <CheckCircle2 size={18} />
                  <div>
                    <strong>{stats.lastImport.fileName}</strong>
                    <span>{formatDate(stats.lastImport.createdAt)}</span>
                  </div>
                </div>
                <div className="import-metrics">
                  <span>
                    <strong>{formatInt(stats.lastImport.importedCount)}</strong>
                    nuevos
                  </span>
                  <span>
                    <strong>{formatInt(stats.lastImport.updatedCount)}</strong>
                    actualizados
                  </span>
                  <span>
                    <strong>{formatInt(stats.lastImport.warningCount)}</strong>
                    alertas
                  </span>
                </div>
                <button
                  type="button"
                  className="ghost-button full"
                  onClick={() => onNavigate("import")}
                >
                  <RefreshCw size={15} />
                  Importar de nuevo
                </button>
              </div>
            ) : (
              <div className="empty-state compact">
                <FileSpreadsheet size={28} />
                <strong>Aún no hay importaciones</strong>
                <p>Carga el Excel para iniciar el catálogo.</p>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => onNavigate("import")}
                >
                  Importar ahora
                </button>
              </div>
            )}
          </article>
        </div>
      </section>

      <section className="card roadmap-card">
        <div className="card-header">
          <div>
            <h2>Accesos rápidos</h2>
            <p>Operación completa: ventas, compras, fiado, reportes y SUNAT.</p>
          </div>
          <span className="badge badge-teal">Fases 1–5</span>
        </div>
        <div className="roadmap-grid">
          {[
            ["Punto de venta", "Escaneo, carrito, fiado e impresión.", "pos"],
            ["Caja y turnos", "Apertura, arqueo y cierre.", "cash"],
            ["Compras", "Recepción, costo promedio y proveedores.", "purchases"],
            ["Reportes y SUNAT", "Márgenes, kardex, cola SUNAT y respaldos.", "reports"],
          ].map(([title, text, page]) => (
            <button
              type="button"
              className="roadmap-item"
              key={title}
              onClick={() => onNavigate(page as PageKey)}
            >
              <strong>{title}</strong>
              <span>{text}</span>
              <ArrowRight size={15} />
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="page-stack" aria-busy="true">
      <div className="stats-grid">
        {Array.from({ length: 4 }).map((_, index) => (
          <div className="stat-card skeleton-card" key={index}>
            <div className="skeleton skeleton-icon" />
            <div className="skeleton-lines">
              <div className="skeleton skeleton-line short" />
              <div className="skeleton skeleton-line" />
              <div className="skeleton skeleton-line tiny" />
            </div>
          </div>
        ))}
      </div>
      <div className="dashboard-grid">
        <div className="card skeleton-panel" />
        <div className="card skeleton-panel" />
      </div>
    </div>
  );
}
