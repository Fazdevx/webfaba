import { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDollarSign,
  Clock,
  Database,
  FileSpreadsheet,
  Info,
  Loader2,
  RefreshCw,
  Upload,
  XCircle,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { importProductsFromExcelFile } from "../api";
import type { ImportIssue, ImportSummary } from "../types";
import { formatInt, formatMoney } from "../format";

type ImportPageProps = {
  onImported: () => void;
  hasProducts: boolean;
};

type IssueFilter = "all" | "error" | "warning";

export function ImportPage({ onImported, hasProducts }: ImportPageProps) {
  const [importing, setImporting] = useState(false);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<IssueFilter>("all");

  const errors = useMemo(
    () => summary?.issues.filter((issue) => issue.level === "error") ?? [],
    [summary],
  );
  const warnings = useMemo(
    () => summary?.issues.filter((issue) => issue.level === "warning") ?? [],
    [summary],
  );
  const visibleIssues = useMemo(() => {
    if (!summary) return [];
    if (filter === "error") return errors;
    if (filter === "warning") return warnings;
    return summary.issues;
  }, [errors, filter, summary, warnings]);

  function chooseFile() {
    setError(null);
    fileInputRef.current?.click();
  }

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setSelectedName(file.name);
    await runImport(file);
  }

  async function runImport(file: File) {
    setImporting(true);
    setSummary(null);
    setError(null);
    try {
      const result = await importProductsFromExcelFile(file);
      setSummary(result);
      setFilter("all");
      onImported();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setImporting(false);
    }
  }

  const fileName = selectedName;

  return (
    <div className="page-stack">
      <section className="import-hero">
        <div className="import-hero-copy">
          <span className="badge badge-teal">Carga masiva</span>
          <h2>Importa el catálogo desde Excel</h2>
          <p>
            La importación valida códigos duplicados, stock negativo, precios bajo
            costo, unidades desconocidas y conversiones por paquete antes de cargar
            los productos.
          </p>
          <div className="import-hero-actions">
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.xlsm"
              hidden
              onChange={(event) => void handleFileChange(event)}
            />
            <button
              type="button"
              className="primary-button"
              onClick={chooseFile}
              disabled={importing}
            >
              {importing ? (
                <Loader2 size={18} className="spin" />
              ) : (
                <Upload size={18} />
              )}
              {importing ? "Importando…" : "Seleccionar Excel"}
            </button>
            {summary ? (
              <button
                type="button"
                className="secondary-button"
                onClick={() => setSummary(null)}
                disabled={importing}
              >
                <RefreshCw size={16} />
                Limpiar resultado
              </button>
            ) : null}
          </div>
          {fileName ? (
            <span className="selected-file">
              <FileSpreadsheet size={14} />
              {fileName}
            </span>
          ) : null}
        </div>
        <div className="import-hero-visual" aria-hidden="true">
          <div className="sheet-stack">
            <div className="sheet sheet-back" />
            <div className="sheet sheet-mid" />
            <div className="sheet sheet-front">
              <div className="sheet-row header" />
              <div className="sheet-row" />
              <div className="sheet-row short" />
              <div className="sheet-row" />
              <div className="sheet-row tiny" />
              <div className="sheet-badge">
                <CheckCircle2 size={18} />
              </div>
            </div>
          </div>
        </div>
      </section>

      {error ? (
        <div className="error-panel">
          <XCircle size={22} />
          <div>
            <strong>La importación no se completó</strong>
            <p>{error}</p>
          </div>
        </div>
      ) : null}

      {importing ? (
        <section className="card progress-card" aria-live="polite">
          <Loader2 size={24} className="spin" />
          <div>
            <strong>Procesando el archivo…</strong>
            <p>
              Estamos creando productos, presentaciones, códigos de barras y el
              stock inicial. Esto puede tardar unos segundos.
            </p>
          </div>
        </section>
      ) : null}

      {summary ? (
        <>
          <section className="import-result-grid">
            <ResultCard
              label="Filas leídas"
              value={formatInt(summary.totalRows)}
              icon={Database}
              tone="slate"
            />
            <ResultCard
              label="Nuevos"
              value={formatInt(summary.imported)}
              icon={CheckCircle2}
              tone="teal"
            />
            <ResultCard
              label="Actualizados"
              value={formatInt(summary.updated)}
              icon={RefreshCw}
              tone="blue"
            />
            <ResultCard
              label="Omitidos"
              value={formatInt(summary.skipped)}
              icon={XCircle}
              tone="amber"
            />
            <ResultCard
              label="Valor inventario"
              value={formatMoney(summary.inventoryValueCents)}
              icon={CircleDollarSign}
              tone="teal"
            />
            <ResultCard
              label="Duración"
              value={`${(summary.durationMs / 1000).toFixed(1)} s`}
              icon={Clock}
              tone="slate"
            />
          </section>

          <section className="card result-summary-card">
            <div className="card-header">
              <div>
                <h2>Resultado de la importación</h2>
                <p className="mono">{summary.fileName}</p>
              </div>
              <div className="result-badges">
                <span className="badge badge-red">{errors.length} errores</span>
                <span className="badge badge-amber">
                  {warnings.length} advertencias
                </span>
              </div>
            </div>

            <div className="issue-tabs" role="tablist" aria-label="Filtrar incidencias">
              <button
                type="button"
                role="tab"
                className={filter === "all" ? "active" : ""}
                aria-selected={filter === "all"}
                onClick={() => setFilter("all")}
              >
                Todo <span>{formatInt(summary.issues.length)}</span>
              </button>
              <button
                type="button"
                role="tab"
                className={filter === "error" ? "active" : ""}
                aria-selected={filter === "error"}
                onClick={() => setFilter("error")}
              >
                Errores <span>{formatInt(errors.length)}</span>
              </button>
              <button
                type="button"
                role="tab"
                className={filter === "warning" ? "active" : ""}
                aria-selected={filter === "warning"}
                onClick={() => setFilter("warning")}
              >
                Advertencias <span>{formatInt(warnings.length)}</span>
              </button>
            </div>

            {visibleIssues.length === 0 ? (
              <div className="empty-state compact success">
                <CheckCircle2 size={28} />
                <strong>Sin incidencias en esta categoría</strong>
                <p>La carga se completó correctamente.</p>
              </div>
            ) : (
              <div className="issue-list">
                {visibleIssues.slice(0, 200).map((issue, index) => (
                  <IssueRow issue={issue} key={`${issue.row}-${index}`} />
                ))}
                {visibleIssues.length > 200 ? (
                  <p className="issue-more">
                    Mostrando las primeras 200 incidencias de{" "}
                    {formatInt(visibleIssues.length)}.
                  </p>
                ) : null}
              </div>
            )}
          </section>
        </>
      ) : null}

      {!summary && !importing ? (
        <section className="import-info-grid">
          <article className="card">
            <div className="icon-title">
              <span className="soft-icon teal">
                <FileSpreadsheet size={19} />
              </span>
              <div>
                <h3>Formato esperado</h3>
                <p>El mismo export de productos que ya tienes.</p>
              </div>
            </div>
            <ul className="check-list">
              <li>Código, código de barras y otros códigos.</li>
              <li>Nombre, categoría, subcategoría y marca.</li>
              <li>Precio de venta, costo y stock.</li>
              <li>Conversión por paquete, caja o docena.</li>
            </ul>
          </article>

          <article className="card">
            <div className="icon-title">
              <span className="soft-icon amber">
                <AlertTriangle size={19} />
              </span>
              <div>
                <h3>Qué se valida</h3>
                <p>La importación no modifica tu Excel original.</p>
              </div>
            </div>
            <ul className="check-list">
              <li>Stock negativo se corrige a 0 y se reporta.</li>
              <li>Precio menor al costo queda marcado para revisión.</li>
              <li>Códigos duplicados dentro del archivo se omiten.</li>
              <li>Conversiones y unidades raras se reportan.</li>
            </ul>
          </article>

          <article className="card">
            <div className="icon-title">
              <span className="soft-icon blue">
                <Info size={19} />
              </span>
              <div>
                <h3>Buenas prácticas</h3>
                <p>Para un negocio real, el stock ideal es el conteo físico.</p>
              </div>
            </div>
            <ul className="check-list">
              <li>Haz una copia de seguridad antes de importar.</li>
              <li>Revisa los productos con margen negativo.</li>
              <li>Confirma el stock antes de abrir la caja.</li>
              <li>Vuelve a importar el mismo archivo sin duplicar.</li>
            </ul>
          </article>
        </section>
      ) : null}

      {hasProducts && !summary ? (
        <div className="info-strip">
          <Info size={16} />
          <span>
            Ya hay productos cargados. Si vuelves a importar el mismo archivo, se
            actualizarán los datos del catálogo y no se duplicará el stock inicial.
          </span>
        </div>
      ) : null}
    </div>
  );
}

function ResultCard({
  label,
  value,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  icon: LucideIcon;
  tone: "teal" | "amber" | "blue" | "slate";
}) {
  return (
    <article className={`result-card tone-${tone}`}>
      <span className="result-icon">
        <Icon size={18} />
      </span>
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
    </article>
  );
}

function IssueRow({ issue }: { issue: ImportIssue }) {
  const isError = issue.level === "error";
  return (
    <div className={`issue-row ${isError ? "error" : "warning"}`}>
      <span className="issue-icon">
        {isError ? <XCircle size={16} /> : <AlertTriangle size={16} />}
      </span>
      <span className="issue-row-number">Fila {issue.row}</span>
      <div className="issue-copy">
        <strong>{issue.product ?? "Sin producto"}</strong>
        <span>{issue.message}</span>
      </div>
    </div>
  );
}
