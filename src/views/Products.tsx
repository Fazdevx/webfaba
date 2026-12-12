import { lazy, Suspense, useEffect, useState } from "react";

const BarcodeScanner = lazy(() => import("../components/BarcodeScanner"));
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  PackageSearch,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { adjustStock, findPosProductByBarcode, getProductEdit, listProducts, saveProduct } from "../api";
import type { PageKey, Product, ProductEditDetail, ProductPage } from "../types";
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

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setOffset(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    listProducts(debouncedSearch, PAGE_SIZE, offset)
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
  }, [debouncedSearch, offset, refreshKey, reloadToken]);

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
            className="icon-button mobile-only"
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
        <div className="table-wrap">
          <table className="data-table products-table">
            <thead>
              <tr>
                <th>Producto</th>
                <th>Código</th>
                <th className="align-right">Costo</th>
                <th className="align-right">Precio</th>
                <th className="align-right">Margen</th>
                <th className="align-right">Stock</th>
                <th>Estado</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {loading && items.length === 0
                ? Array.from({ length: 8 }).map((_, index) => (
                    <tr key={`skeleton-${index}`} className="skeleton-row">
                      <td colSpan={8}>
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

        {!loading && items.length === 0 ? (
          <div className="empty-state">
            <PackageSearch size={34} />
            <strong>
              {debouncedSearch
                ? "No encontramos productos con esa búsqueda"
                : "El catálogo está vacío"}
            </strong>
            <p>
              {debouncedSearch
                ? "Prueba con otro nombre, SKU o código de barras."
                : "Importa el Excel para cargar productos, precios y stock, o crea el primero manualmente."}
            </p>
            {!debouncedSearch ? (
              <button
                type="button"
                className="primary-button"
                onClick={() => onNavigate("import")}
              >
                <FileSpreadsheet size={17} />
                Importar Excel
              </button>
            ) : null}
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

export function ExpiryPill({ expiresAt }: { expiresAt: string | null }) {
  if (!expiresAt) return null;
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  if (expiresAt < todayStr) {
    return <span className="status-pill danger">Vencido {expiresAt}</span>;
  }
  const days = Math.round(
    (Date.UTC(...(expiresAt.split("-").map(Number) as [number, number, number])) -
      Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) /
      86_400_000,
  );
  if (days <= 30) {
    return (
      <span className="status-pill warning">
        <AlertTriangle size={13} /> Vence en {days}d
      </span>
    );
  }
  return <span className="status-pill ok">Vence {expiresAt}</span>;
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
        <ExpiryPill expiresAt={product.expiresAt} />
        {product.reviewRequired ? (
          <span className="status-pill warning">
            <AlertTriangle size={13} />
            Revisar
          </span>
        ) : product.expiresAt ? null : (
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
