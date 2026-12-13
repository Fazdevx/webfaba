import { lazy, Suspense, useEffect, useState } from "react";

const BarcodeScanner = lazy(() => import("../components/BarcodeScanner"));
import {
  AlertTriangle,
  ArrowUpDown,
  CalendarDays,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Filter,
  PackageSearch,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Tag,
  X,
} from "lucide-react";
import {
  adjustStock,
  findPosProductByBarcode,
  getProductEdit,
  listProductFilterOptions,
  listProducts,
  saveProduct,
} from "../api";
import type {
  PageKey,
  Product,
  ProductEditDetail,
  ProductExpiryFilter,
  ProductFilterOptions,
  ProductPage,
  ProductSort,
  ProductStockFilter,
} from "../types";
import {
  centsToInput,
  formatCost,
  formatInt,
  formatMoney,
  formatPercent,
  formatQty,
  marginClass,
  microsToInput,
  parseCostToMicros,
  parseMoneyToCents,
} from "../format";

type ProductsProps = {
  onNavigate: (page: PageKey) => void;
  refreshKey: number;
};

const PAGE_SIZE = 40;

export function Products({ onNavigate, refreshKey }: ProductsProps) {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<ProductPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [showScanner, setShowScanner] = useState(false);
  const [creating, setCreating] = useState(false);

  const [categoryId, setCategoryId] = useState("all");
  const [brand, setBrand] = useState("all");
  const [stockFilter, setStockFilter] = useState<ProductStockFilter>("all");
  const [expiryFilter, setExpiryFilter] = useState<ProductExpiryFilter>("all");
  const [sort, setSort] = useState<ProductSort>("name");
  const [filterOptions, setFilterOptions] = useState<ProductFilterOptions | null>(null);

  const hasActiveFilters =
    debouncedSearch !== "" ||
    categoryId !== "all" ||
    brand !== "all" ||
    stockFilter !== "all" ||
    expiryFilter !== "all" ||
    sort !== "name";

  function applyFilterChange(setter: () => void) {
    setter();
    setOffset(0);
  }

  function clearFilters() {
    applyFilterChange(() => {
      setSearch("");
      setDebouncedSearch("");
      setCategoryId("all");
      setBrand("all");
      setStockFilter("all");
      setExpiryFilter("all");
      setSort("name");
    });
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setOffset(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    listProductFilterOptions()
      .then((options) => {
        if (!cancelled) setFilterOptions(options);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [refreshKey, reloadToken]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    listProducts(debouncedSearch, PAGE_SIZE, offset, {
      categoryId,
      brand,
      stockFilter,
      expiryFilter,
      sort,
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
  }, [debouncedSearch, offset, refreshKey, reloadToken, categoryId, brand, stockFilter, expiryFilter, sort]);

  const total = page?.total ?? 0;
  const items = page?.items ?? [];
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const canGoBack = offset > 0;
  const canGoForward = offset + PAGE_SIZE < total;

  return (
    <div className="page-stack">
      <section className="toolbar-card">
        <div className="search-box">
          <Search size={18} />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar por nombre, SKU o código de barras…"
            aria-label="Buscar productos"
          />
          <button
            type="button"
            className="icon-button"
            onClick={() => setShowScanner(true)}
            title="Buscar escaneando el código de barras con la cámara"
            aria-label="Escanear código de barras con la cámara"
          >
            <Camera size={18} />
          </button>
        </div>
        <div className="toolbar-actions">
          <span className="result-count">
            {loading ? "Buscando…" : `${formatInt(total)} productos`}
          </span>
          <button
            type="button"
            className="ghost-button"
            onClick={() => setReloadToken((value) => value + 1)}
            title="Recargar"
          >
            <RefreshCw size={16} />
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={() => onNavigate("import")}
          >
            <FileSpreadsheet size={17} />
            Importar Excel
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => { setCreating(true); setEditingId(null); setNotice(null); }}
          >
            <Plus size={17} />
            Nuevo producto
          </button>
        </div>
      </section>

      <section className="card products-filter-card" aria-label="Filtros de productos">
        <div className="products-filters">
          <label className="field">
            <span><Tag size={13} /> Categoría</span>
            <select
              value={categoryId}
              onChange={(event) => applyFilterChange(() => setCategoryId(event.target.value))}
              aria-label="Filtrar por categoría"
            >
              <option value="all">Todas las categorías</option>
              {(filterOptions?.categories ?? []).map((category) => (
                <option key={category.id} value={category.id}>
                  {category.label} ({formatInt(category.productCount)})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Marca</span>
            <select
              value={brand}
              onChange={(event) => applyFilterChange(() => setBrand(event.target.value))}
              aria-label="Filtrar por marca"
            >
              <option value="all">Todas las marcas</option>
              {(filterOptions?.brands ?? []).map((brandOption) => (
                <option key={brandOption.name} value={brandOption.name}>
                  {brandOption.name} ({formatInt(brandOption.productCount)})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span><PackageSearch size={13} /> Stock</span>
            <select
              value={stockFilter}
              onChange={(event) => applyFilterChange(() => setStockFilter(event.target.value as ProductStockFilter))}
              aria-label="Filtrar por stock"
            >
              <option value="all">Todo el stock</option>
              <option value="in">Con stock</option>
              <option value="low">Stock bajo (en o bajo el mínimo)</option>
              <option value="out">Sin stock</option>
              <option value="negative">Stock negativo</option>
            </select>
          </label>
          <label className="field">
            <span><CalendarDays size={13} /> Vencimiento</span>
            <select
              value={expiryFilter}
              onChange={(event) => applyFilterChange(() => setExpiryFilter(event.target.value as ProductExpiryFilter))}
              aria-label="Filtrar por vencimiento"
            >
              <option value="all">Todas las fechas</option>
              <option value="expired">Vencidos</option>
              <option value="soon">Por vencer (30 días)</option>
              <option value="valid">Vigentes (&gt; 30 días)</option>
              <option value="none">Sin fecha de vencimiento</option>
            </select>
          </label>
          <label className="field">
            <span><ArrowUpDown size={13} /> Ordenar</span>
            <select
              value={sort}
              onChange={(event) => applyFilterChange(() => setSort(event.target.value as ProductSort))}
              aria-label="Ordenar productos"
            >
              <option value="name">Nombre A–Z</option>
              <option value="expiry">Vencimiento más cercano</option>
              <option value="stockAsc">Stock: de menor a mayor</option>
              <option value="priceDesc">Precio: de mayor a menor</option>
              <option value="priceAsc">Precio: de menor a mayor</option>
            </select>
          </label>
        </div>

        <div className="filter-chips" role="group" aria-label="Filtros rápidos">
          <button
            type="button"
            className={`filter-chip${!hasActiveFilters ? " active" : ""}`}
            onClick={clearFilters}
          >
            <Filter size={13} /> Todos
            {filterOptions ? <span className="chip-count">{formatInt(filterOptions.counts.total)}</span> : null}
          </button>
          {filterOptions && filterOptions.counts.outOfStock > 0 ? (
            <button
              type="button"
              className={`filter-chip danger${stockFilter === "out" ? " active" : ""}`}
              onClick={() => applyFilterChange(() => setStockFilter(stockFilter === "out" ? "all" : "out"))}
              aria-pressed={stockFilter === "out"}
            >
              Sin stock <span className="chip-count">{formatInt(filterOptions.counts.outOfStock)}</span>
            </button>
          ) : null}
          {filterOptions && filterOptions.counts.lowStock > 0 ? (
            <button
              type="button"
              className={`filter-chip warning${stockFilter === "low" ? " active" : ""}`}
              onClick={() => applyFilterChange(() => setStockFilter(stockFilter === "low" ? "all" : "low"))}
              aria-pressed={stockFilter === "low"}
            >
              Stock bajo <span className="chip-count">{formatInt(filterOptions.counts.lowStock)}</span>
            </button>
          ) : null}
          {filterOptions && filterOptions.counts.expired > 0 ? (
            <button
              type="button"
              className={`filter-chip danger${expiryFilter === "expired" ? " active" : ""}`}
              onClick={() => applyFilterChange(() => setExpiryFilter(expiryFilter === "expired" ? "all" : "expired"))}
              aria-pressed={expiryFilter === "expired"}
            >
              <CalendarDays size={13} /> Vencidos <span className="chip-count">{formatInt(filterOptions.counts.expired)}</span>
            </button>
          ) : null}
          {filterOptions && filterOptions.counts.expiringSoon > 0 ? (
            <button
              type="button"
              className={`filter-chip warning${expiryFilter === "soon" ? " active" : ""}`}
              onClick={() => applyFilterChange(() => setExpiryFilter(expiryFilter === "soon" ? "all" : "soon"))}
              aria-pressed={expiryFilter === "soon"}
            >
              <CalendarDays size={13} /> Por vencer (30 días) <span className="chip-count">{formatInt(filterOptions.counts.expiringSoon)}</span>
            </button>
          ) : null}
          {filterOptions && filterOptions.counts.noExpiry > 0 ? (
            <button
              type="button"
              className={`filter-chip${expiryFilter === "none" ? " active" : ""}`}
              onClick={() => applyFilterChange(() => setExpiryFilter(expiryFilter === "none" ? "all" : "none"))}
              aria-pressed={expiryFilter === "none"}
            >
              Sin fecha <span className="chip-count">{formatInt(filterOptions.counts.noExpiry)}</span>
            </button>
          ) : null}
          {hasActiveFilters ? (
            <button type="button" className="filter-chip clear" onClick={clearFilters}>
              <RotateCcw size={13} /> Limpiar filtros
            </button>
          ) : null}
        </div>
      </section>

      {error ? (
        <div className="error-panel">
          <AlertTriangle size={22} />
          <div>
            <strong>No se pudo cargar el catálogo</strong>
            <p>{error}</p>
          </div>
        </div>
      ) : null}
      {notice ? (
        <div className="inline-alert success">
          <CheckCircle2 size={16} />
          <span>{notice}</span>
        </div>
      ) : null}

      <section className="card table-card">
        <div className="table-wrap products-table-wrap">
          <table className="data-table products-table">
            <thead>
              <tr>
                <th>Producto</th>
                <th>Código</th>
                <th className="align-right">Costo</th>
                <th className="align-right">Precio</th>
                <th className="align-right">Margen</th>
                <th className="align-right">Stock</th>
                <th>Vencimiento</th>
                <th>Estado</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {loading && items.length === 0
                ? Array.from({ length: 8 }).map((_, index) => (
                    <tr key={`skeleton-${index}`} className="skeleton-row">
                      <td colSpan={9}>
                        <div className="skeleton skeleton-line" />
                      </td>
                    </tr>
                  ))
                : items.map((product) => (
                    <ProductTableRow
                      key={product.id}
                      product={product}
                      onEdit={() => { setEditingId(product.id); setCreating(false); setNotice(null); }}
                    />
                  ))}
            </tbody>
          </table>
        </div>

        <div className="product-cards" aria-label="Productos en tarjetas">
          {loading && items.length === 0
            ? Array.from({ length: 5 }).map((_, index) => (
                <div key={`card-skeleton-${index}`} className="product-card">
                  <div className="skeleton skeleton-line" />
                  <div className="skeleton skeleton-line short" />
                </div>
              ))
            : items.map((product) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  onEdit={() => { setEditingId(product.id); setCreating(false); setNotice(null); }}
                />
              ))}
        </div>

        {!loading && items.length === 0 ? (
          <div className="empty-state">
            <PackageSearch size={34} />
            <strong>
              {hasActiveFilters
                ? "Sin productos con esos filtros"
                : "El catálogo está vacío"}
            </strong>
            <p>
              {hasActiveFilters
                ? "Prueba con otra categoría, stock o vencimiento, o limpia los filtros para ver todo el catálogo."
                : "Importa el Excel para cargar productos, precios y stock, o crea el primero manualmente."}
            </p>
            {hasActiveFilters ? (
              <button type="button" className="secondary-button" onClick={clearFilters}>
                <RotateCcw size={15} /> Limpiar filtros
              </button>
            ) : (
              <button
                type="button"
                className="primary-button"
                onClick={() => onNavigate("import")}
              >
                <FileSpreadsheet size={17} />
                Importar Excel
              </button>
            )}
          </div>
        ) : null}

        <div className="table-footer">
          <span>
            Página {currentPage} de {totalPages}
            {page ? ` · ${formatInt(page.total)} registros` : ""}
          </span>
          <div className="pagination">
            <button
              type="button"
              className="icon-button"
              disabled={!canGoBack || loading}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              title="Anterior"
            >
              <ChevronLeft size={17} />
            </button>
            <button
              type="button"
              className="icon-button"
              disabled={!canGoForward || loading}
              onClick={() => setOffset(offset + PAGE_SIZE)}
              title="Siguiente"
            >
              <ChevronRight size={17} />
            </button>
          </div>
        </div>
      </section>

      {showScanner ? (
        <Suspense fallback={null}>
          <BarcodeScanner
            open={showScanner}
            title="Escanear código de barras"
            onClose={() => setShowScanner(false)}
            onDetected={async (code) => {
              setShowScanner(false);
              setSearch(code);
              setError(null);
              const product = await findPosProductByBarcode(code).catch(() => null);
              if (product) {
                setCreating(false);
                setEditingId(product.id);
                setNotice(null);
              } else {
                setError(
                  `Código «${code}» no encontrado en el catálogo. Puedes crearlo con «Nuevo producto».`,
                );
              }
            }}
          />
        </Suspense>
      ) : null}

      {creating || editingId ? (
        <ProductEditor
          productId={editingId}
          onClose={() => { setCreating(false); setEditingId(null); }}
          onSaved={(message) => {
            setCreating(false);
            setEditingId(null);
            setNotice(message);
            setReloadToken((value) => value + 1);
          }}
        />
      ) : null}
    </div>
  );
}

/** "2026-08-15" → "15/08/2026" sin pasar por Date (evita corrimientos por zona horaria). */
export function formatExpiryDate(expiresAt: string): string {
  const parts = expiresAt.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return expiresAt;
  const [year, month, day] = parts;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(day)}/${pad(month)}/${year}`;
}

function expiryDaysLeft(expiresAt: string): number {
  const now = new Date();
  return Math.round(
    (Date.UTC(...(expiresAt.split("-").map(Number) as [number, number, number])) -
      Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) /
      86_400_000,
  );
}

type ExpiryTone = "expired" | "urgent" | "soon" | "ok";

function expiryTone(days: number): ExpiryTone {
  if (days < 0) return "expired";
  if (days <= 7) return "urgent";
  if (days <= 30) return "soon";
  return "ok";
}

export function ExpiryPill({ expiresAt }: { expiresAt: string | null }) {
  if (!expiresAt) return null;
  const days = expiryDaysLeft(expiresAt);
  const tone = expiryTone(days);
  const label =
    days < 0
      ? `Vencido hace ${-days}d`
      : days === 0
        ? "Vence hoy"
        : days === 1
          ? "Vence mañana"
          : `Vence en ${days}d`;
  return (
    <span className={`status-pill expiry-pill-${tone}`} title={`Vence el ${formatExpiryDate(expiresAt)}`}>
      {tone === "expired" || tone === "urgent" ? <AlertTriangle size={13} /> : null}
      {label}
    </span>
  );
}

/** Celda completa de vencimiento: fecha legible + estado con días restantes. */
export function ExpiryCell({ expiresAt }: { expiresAt: string | null }) {
  if (!expiresAt) {
    return <span className="expiry-none">Sin fecha</span>;
  }
  return (
    <div className="expiry-cell">
      <span className="expiry-date mono">{formatExpiryDate(expiresAt)}</span>
      <ExpiryPill expiresAt={expiresAt} />
    </div>
  );
}

function ProductTableRow({ product, onEdit }: { product: Product; onEdit: () => void }) {
  const stockLabel = formatQty(product.stockMilli);
  const isOut = product.stockMilli <= 0;
  const isLow =
    product.minStockMilli > 0 && product.stockMilli <= product.minStockMilli;

  return (
    <tr>
      <td>
        <div className="product-cell">
          <strong>{product.name}</strong>
          <span>
            {product.category ?? "Sin categoría"}
            {product.brand ? ` · ${product.brand}` : ""}
          </span>
        </div>
      </td>
      <td>
        <div className="code-cell">
          <span className="mono">{product.barcode ?? product.sku}</span>
          {product.barcode ? <small>SKU {product.sku}</small> : null}
        </div>
      </td>
      <td className="align-right muted-cell">{formatCost(product.costMicros)}</td>
      <td className="align-right strong-cell">
        {formatMoney(product.salePriceCents)}
      </td>
      <td className="align-right">
        <span className={`margin-pill ${marginClass(product.marginBps)}`}>
          {formatPercent(product.marginBps)}
        </span>
      </td>
      <td className="align-right">
        <span className={`stock-pill${isOut ? " out" : isLow ? " low" : ""}`}>
          {stockLabel} {product.unit.toLowerCase()}
        </span>
      </td>
      <td>
        <ExpiryCell expiresAt={product.expiresAt} />
      </td>
      <td>
        {product.reviewRequired ? (
          <span className="status-pill warning">
            <AlertTriangle size={13} />
            Revisar
          </span>
        ) : (
          <span className="status-pill ok">OK</span>
        )}
      </td>
      <td className="align-right">
        <button type="button" className="ghost-button tiny" onClick={onEdit} title="Editar producto">
          <Pencil size={14} /> Editar
        </button>
      </td>
    </tr>
  );
}

/** Tarjeta de producto para pantallas chicas (reemplaza la tabla en móvil). */
function ProductCard({ product, onEdit }: { product: Product; onEdit: () => void }) {
  const isOut = product.stockMilli <= 0;
  const isLow =
    product.minStockMilli > 0 && product.stockMilli <= product.minStockMilli;

  return (
    <article className="product-card">
      <div className="product-card-head">
        <div className="product-card-title">
          <strong>{product.name}</strong>
          <span>
            {product.category ?? "Sin categoría"}
            {product.brand ? ` · ${product.brand}` : ""}
          </span>
        </div>
        <button type="button" className="icon-button product-card-edit" onClick={onEdit} title="Editar producto" aria-label={`Editar ${product.name}`}>
          <Pencil size={16} />
        </button>
      </div>

      <div className="product-card-metrics">
        <div>
          <span>Precio</span>
          <strong>{formatMoney(product.salePriceCents)}</strong>
        </div>
        <div>
          <span>Costo</span>
          <strong className="muted-cell">{formatCost(product.costMicros)}</strong>
        </div>
        <div>
          <span>Margen</span>
          <span className={`margin-pill ${marginClass(product.marginBps)}`}>
            {formatPercent(product.marginBps)}
          </span>
        </div>
        <div>
          <span>Stock</span>
          <span className={`stock-pill${isOut ? " out" : isLow ? " low" : ""}`}>
            {formatQty(product.stockMilli)} {product.unit.toLowerCase()}
          </span>
        </div>
      </div>

      <div className="product-card-foot">
        <span className="mono muted-cell">{product.barcode ?? product.sku}</span>
        <ExpiryCell expiresAt={product.expiresAt} />
        {product.reviewRequired ? (
          <span className="status-pill warning">
            <AlertTriangle size={13} /> Revisar
          </span>
        ) : null}
      </div>
    </article>
  );
}

function ProductEditor({
  productId,
  onClose,
  onSaved,
}: {
  productId: string | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const isNew = productId === null;
  const [loading, setLoading] = useState(!isNew);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProductEditDetail | null>(null);

  const [sku, setSku] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [brand, setBrand] = useState("");
  const [barcode, setBarcode] = useState("");
  const [price, setPrice] = useState("0.00");
  const [cost, setCost] = useState("0");
  const [minStock, setMinStock] = useState("0");
  const [maxStock, setMaxStock] = useState("0");
  const [taxRate, setTaxRate] = useState("1800");
  const [expires, setExpires] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [clearReview, setClearReview] = useState(false);

  const [counted, setCounted] = useState("");
  const [adjustReason, setAdjustReason] = useState("");

  useEffect(() => {
    if (!productId) return;
    let cancelled = false;
    setLoading(true);
    getProductEdit(productId)
      .then((next) => {
        if (cancelled) return;
        setDetail(next);
        setSku(next.sku);
        setName(next.name);
        setDescription(next.description ?? "");
        setCategory(next.category ?? "");
        setBrand(next.brand ?? "");
        const base = next.units.find((u) => u.isDefault);
        setPrice(centsToInput(base?.priceCents ?? 0));
        setCost(microsToInput(base?.costMicros ?? 0));
        setMinStock(String(next.minStockMilli / 1000));
        setMaxStock(String(next.maxStockMilli / 1000));
        setTaxRate(String(next.taxRateBps));
        setExpires(next.expiresAt ?? "");
        setIsActive(next.isActive);
        setCounted(String(next.stockMilli / 1000));
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [productId]);

  async function handleSave() {
    setBusy(true);
    setError(null);
    try {
      const saved = await saveProduct({
        id: productId,
        sku: sku.trim(),
        name: name.trim(),
        description: description.trim() || null,
        categoryName: category.trim() || null,
        brandName: brand.trim() || null,
        barcode: barcode.trim() || null,
        expiresAt: expires.trim() || null,
        salePriceCents: parseMoneyToCents(price),
        costMicros: parseCostToMicros(cost),
        minStockMilli: Math.round((Number(minStock.replace(",", ".")) || 0) * 1000),
        maxStockMilli: Math.round((Number(maxStock.replace(",", ".")) || 0) * 1000),
        taxRateBps: Number(taxRate) || 0,
        isActive,
        clearReview,
      });
      onSaved(isNew ? `Producto «${saved.name}» creado.` : `Producto «${saved.name}» actualizado.`);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleAdjust() {
    if (!productId) return;
    const countedMilli = Math.round((Number(counted.replace(",", ".")) || 0) * 1000);
    setBusy(true);
    setError(null);
    try {
      const updated = await adjustStock(productId, countedMilli, adjustReason.trim() || undefined);
      setDetail(updated);
      setCounted(String(updated.stockMilli / 1000));
      setAdjustReason("");
      setError(null);
      onSaved(`Stock de «${updated.name}» ajustado a ${formatQty(updated.stockMilli)} según conteo físico.`);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation">
      <div className="modal product-editor-modal" role="dialog" aria-modal="true" aria-label={isNew ? "Nuevo producto" : "Editar producto"}>
        <button type="button" className="modal-close" onClick={onClose} aria-label="Cerrar"><X size={18} /></button>
        <h2>{isNew ? "Nuevo producto" : "Editar producto"}</h2>
        <p className="modal-subtitle">
          {loading ? "Cargando…" : detail ? `${detail.sku} · stock actual ${formatQty(detail.stockMilli)}` : "Completa los datos del producto."}
        </p>

        {error ? <div className="inline-alert"><AlertTriangle size={16} /><span>{error}</span></div> : null}
        {detail?.reviewRequired ? (
          <div className="inline-alert">
            <AlertTriangle size={16} />
            <span>Marcado para revisión{detail.reviewNotes ? `: ${detail.reviewNotes}` : ""}</span>
          </div>
        ) : null}
        {detail && detail.units.length > 1 ? (
          <div className="editor-units">
            {detail.units.map((unit) => (
              <span key={unit.id} className="unit-chip static">
                {unit.name} · {formatMoney(unit.priceCents)}{unit.isDefault ? " (base)" : ""}
              </span>
            ))}
          </div>
        ) : null}
        {detail && detail.barcodes.length > 0 ? (
          <p className="field-hint">Códigos: {detail.barcodes.join(", ")}</p>
        ) : null}

        <div className="form-grid">
          <label className="field"><span>SKU *</span><input value={sku} onChange={(e) => setSku(e.target.value)} /></label>
          <label className="field"><span>Nombre *</span><input value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field span-2"><span>Descripción</span><input value={description} onChange={(e) => setDescription(e.target.value)} /></label>
          <label className="field"><span>Categoría</span><input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Padre / Hija" /></label>
          <label className="field"><span>Marca</span><input value={brand} onChange={(e) => setBrand(e.target.value)} /></label>
          <label className="field"><span>Nuevo código de barras</span><input value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="Opcional, si no existe" /></label>
          <label className="field"><span>Precio de venta (S/)</span><input type="text" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
          <label className="field"><span>Costo neto unitario (S/)</span><input type="text" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></label>
          <label className="field"><span>Stock mínimo</span><input type="number" min="0" step="0.001" value={minStock} onChange={(e) => setMinStock(e.target.value)} /></label>
          <label className="field"><span>Stock máximo</span><input type="number" min="0" step="0.001" value={maxStock} onChange={(e) => setMaxStock(e.target.value)} /></label>
          <label className="field"><span>Fecha de vencimiento</span><input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></label>
          <label className="field"><span>IGV</span>
            <select value={taxRate} onChange={(e) => setTaxRate(e.target.value)}>
              <option value="1800">Gravado 18%</option>
              <option value="0">Exonerado 0%</option>
            </select>
          </label>
          <div className="check-field">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} id="prod-active" />
            <label htmlFor="prod-active">Activo para vender</label>
          </div>
          {detail?.reviewRequired ? (
            <div className="check-field">
              <input type="checkbox" checked={clearReview} onChange={(e) => setClearReview(e.target.checked)} id="prod-review" />
              <label htmlFor="prod-review">Marcar como revisado (quitar alerta)</label>
            </div>
          ) : null}
        </div>

        <div className="modal-actions">
          <button type="button" className="primary-button" disabled={busy || loading} onClick={() => void handleSave()}>
            {busy ? "Guardando…" : isNew ? "Crear producto" : "Guardar cambios"}
          </button>
          <button type="button" className="secondary-button" onClick={onClose}>Cancelar</button>
        </div>

        {!isNew && detail ? (
          <div className="stock-adjust-box">
            <h3>Ajuste por conteo físico</h3>
            <p className="field-hint">Stock del sistema: <strong>{formatQty(detail.stockMilli)}</strong>. Ingresa el conteo real; la diferencia queda en el kardex.</p>
            <div className="form-grid">
              <label className="field"><span>Cantidad contada</span><input type="number" min="0" step="0.001" value={counted} onChange={(e) => setCounted(e.target.value)} /></label>
              <label className="field"><span>Motivo</span><input value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)} placeholder="Conteo físico, merma…" /></label>
            </div>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => void handleAdjust()}>Registrar ajuste de stock</button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
