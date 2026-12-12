import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  FileJson,
  KeyRound,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  changeMyPassword,
  clearMyPin,
  setMyPin,
  createBackup,
  createUser,
  clearYapeQr,
  getSettings,
  getSunatCreditPayload,
  getSunatPayload,
  getYapeQr,
  listAuditLog,
  listBackups,
  listSunatDocuments,
  listUsers,
  restoreBackup,
  retrySunatCreditNote,
  retrySunatDocument,
  saveSettings,
  setUserActive,
  setYapeQr,
} from "../api";
import { formatDate } from "../format";
import type { AuditLogRow, BackupRow, SunatDocRow, UserInfo, UserRow } from "../types";

const ROLES = [
  { code: "OWNER", label: "Dueño" },
  { code: "ADMIN", label: "Administrador" },
  { code: "CASHIER", label: "Cajero" },
];

export function SettingsPage({
  user,
  onPasswordChanged,
}: {
  user: UserInfo;
  onPasswordChanged?: () => void;
}) {
  const canSettings = user.permissions.includes("settings.manage");
  const canUsers = user.permissions.includes("users.manage");
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [users, setUsers] = useState<UserRow[]>([]);
  const [newUsername, setNewUsername] = useState("");
  const [newFullName, setNewFullName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState("CASHIER");

  const [currentPassword, setCurrentPassword] = useState("");
  const [nextPassword, setNextPassword] = useState("");

  const [sunatDocs, setSunatDocs] = useState<SunatDocRow[]>([]);
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [yapeQr, setYapePreview] = useState<string | null>(null);

  const get = (key: string) => values[key] ?? "";
  const set = (key: string, value: string) => setValues((c) => ({ ...c, [key]: value }));

  const loadAll = useCallback(() => {
    setLoading(true);
    setError(null);
    Promise.all([getSettings(), listUsers().catch(() => [] as UserRow[]), listSunatDocuments(30).catch(() => [] as SunatDocRow[]), listBackups().catch(() => [] as BackupRow[]), getYapeQr().catch(() => null)])
      .then(([entries, userRows, docs, backupRows, qr]) => {
        setYapePreview(qr);
        const map: Record<string, string> = {};
        for (const entry of entries) map[entry.key] = entry.value;
        setValues(map);
        setUsers(userRows);
        setSunatDocs(docs);
        setBackups(backupRows);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  function saveKeys(keys: string[], label: string) {
    void run(async () => {
      await saveSettings(keys.map((key) => ({ key, value: get(key) })));
      setNotice(`${label} guardado.`);
    });
  }

  function handleCreateUser() {
    void run(async () => {
      await createUser({
        username: newUsername.trim(),
        fullName: newFullName.trim(),
        password: newPassword,
        roleCode: newRole,
      });
      setNewUsername(""); setNewFullName(""); setNewPassword("");
      setNotice("Usuario creado. Ya puede iniciar sesión.");
      setUsers(await listUsers());
    });
  }

  function handleToggleUser(user: UserRow) {
    void run(async () => {
      await setUserActive(user.id, !user.isActive);
      setUsers(await listUsers());
      setNotice(user.isActive ? `${user.username} desactivado.` : `${user.username} activado.`);
    });
  }

  function handleChangePassword() {
    void run(async () => {
      await changeMyPassword(currentPassword, nextPassword);
      setCurrentPassword(""); setNextPassword("");
      setNotice("Contraseña actualizada.");
      onPasswordChanged?.();
    });
  }

  const [pinPassword, setPinPassword] = useState("");
  const [pinNew, setPinNew] = useState("");

  function handleSetPin() {
    void run(async () => {
      await setMyPin(pinPassword, pinNew);
      setPinPassword(""); setPinNew("");
      setNotice("PIN de supervisor actualizado. Podrás autorizar anulaciones de caja sin entregar tu contraseña.");
    });
  }

  function handleClearPin() {
    void run(async () => {
      await clearMyPin(pinPassword);
      setPinPassword(""); setPinNew("");
      setNotice("PIN de supervisor eliminado.");
    });
  }

  function handleRetry(doc: SunatDocRow) {
    void run(async () => {
      const updated = await retrySunatDocument(doc.id);
      setSunatDocs((current) => current.map((d) => (d.id === updated.id ? updated : d)));
      setNotice(`Comprobante ${updated.number}: ${updated.status}. ${updated.providerMessage ?? ""}`);
    });
  }

  function handleRetryCredit(doc: SunatDocRow) {
    void run(async () => {
      const updated = await retrySunatCreditNote(doc.id);
      setSunatDocs((current) => current.map((d) => (d.id === updated.id ? updated : d)));
      setNotice(
        `Nota de crédito de ${updated.number}: ${updated.creditNoteStatus ?? "—"} (intentos: ${updated.creditNoteAttempts}).`,
      );
    });
  }

  function handleExportCreditPayload(doc: SunatDocRow) {
    void run(async () => {
      const payload = await getSunatCreditPayload(doc.id);
      const blob = new Blob([payload], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `sunat-nota-credito-${doc.number}.json`;
      link.click();
      URL.revokeObjectURL(url);
    });
  }

  const [auditRows, setAuditRows] = useState<AuditLogRow[]>([]);
  const [auditQuery, setAuditQuery] = useState("");

  const loadAudit = useCallback((query: string) => {
    listAuditLog(query, 60, 0)
      .then(setAuditRows)
      .catch(() => setAuditRows([]));
  }, []);

  useEffect(() => {
    if (canSettings || canUsers) loadAudit("");
  }, [canSettings, canUsers, loadAudit]);

  function handleExportPayload(doc: SunatDocRow) {
    void run(async () => {
      const payload = await getSunatPayload(doc.id);
      const blob = new Blob([payload], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `sunat-${doc.number}.json`;
      link.click();
      URL.revokeObjectURL(url);
    });
  }

  const yapeFileRef = useRef<HTMLInputElement>(null);

  async function handleYapeFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("No se pudo leer la imagen."));
        reader.readAsDataURL(file);
      });
      const saved = await setYapeQr(dataUrl);
      setYapePreview(saved);
      setNotice("QR de Yape actualizado. Se mostrará en la pantalla del cliente junto al total de la venta.");
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  function handleClearYapeQr() {
    void run(async () => {
      await clearYapeQr();
      setYapePreview(null);
      setNotice("QR de Yape eliminado.");
    });
  }

  function handleCreateBackup() {
    void run(async () => {
      const created = await createBackup();
      setNotice(`Respaldo creado: ${created.fileName}.`);
      setBackups(await listBackups());
    });
  }

  function handleRestore(backup: BackupRow) {
    if (!window.confirm(`¿Restaurar la base desde «${backup.fileName}»? Se reemplazarán los datos actuales. Se recomienda cerrar la caja antes.`)) {
      return;
    }
    void run(async () => {
      await restoreBackup(backup.fileName);
      setNotice("Base restaurada. Recargando la aplicación…");
      window.setTimeout(() => window.location.reload(), 600);
    });
  }

  return (
    <div className="page-stack">
      <section className="toolbar-card">
        <div>
          <h2 className="section-title"><SettingsIcon size={19} /> Configuración</h2>
          <p className="section-subtitle">Empresa, ticket, facturación SUNAT, usuarios y respaldos de la base de datos.</p>
        </div>
        <button type="button" className="secondary-button" onClick={loadAll} disabled={loading || busy}>
          <RefreshCw size={16} className={loading ? "spin" : ""} /> Actualizar
        </button>
      </section>

      {error ? <div className="inline-alert"><AlertTriangle size={16} /><span>{error}</span></div> : null}
      {notice ? <div className="inline-alert success"><CheckCircle2 size={16} /><span>{notice}</span></div> : null}

      {canSettings ? (
      <div className="settings-grid">
        <section className="card">
          <div className="card-header"><div><h2>Empresa</h2><p>Datos que aparecen en ticket y comprobantes.</p></div></div>
          <div className="form-grid">
            <label className="field"><span>Nombre comercial</span><input value={get("company.name")} onChange={(e) => set("company.name", e.target.value)} /></label>
            <label className="field"><span>Razón social</span><input value={get("company.legal_name")} onChange={(e) => set("company.legal_name", e.target.value)} /></label>
            <label className="field"><span>RUC</span><input value={get("company.tax_id")} onChange={(e) => set("company.tax_id", e.target.value)} placeholder="20…" /></label>
            <label className="field"><span>Moneda</span><input value={get("company.currency")} onChange={(e) => set("company.currency", e.target.value)} /></label>
            <label className="field span-2"><span>Dirección</span><input value={get("company.address")} onChange={(e) => set("company.address", e.target.value)} /></label>
            <label className="field"><span>Teléfono</span><input value={get("company.phone")} onChange={(e) => set("company.phone", e.target.value)} /></label>
            <label className="field"><span>Correo</span><input value={get("company.email")} onChange={(e) => set("company.email", e.target.value)} /></label>
          </div>
          <button type="button" className="primary-button" disabled={busy} onClick={() => saveKeys(["company.name", "company.legal_name", "company.tax_id", "company.currency", "company.address", "company.phone", "company.email"], "Empresa")}>
            <Save size={16} /> Guardar empresa
          </button>
        </section>

        <section className="card">
          <div className="card-header"><div><h2>Ticket e impuestos</h2><p>Encabezado, pie, ancho de papel e IGV.</p></div></div>
          <div className="form-grid">
            <label className="field span-2"><span>Encabezado del ticket</span><input value={get("ticket.header")} onChange={(e) => set("ticket.header", e.target.value)} /></label>
            <label className="field span-2"><span>Pie del ticket</span><input value={get("ticket.footer")} onChange={(e) => set("ticket.footer", e.target.value)} /></label>
            <label className="field"><span>Ancho de papel</span>
              <select value={get("ticket.width_mm") || "80"} onChange={(e) => set("ticket.width_mm", e.target.value)}>
                <option value="80">80 mm</option>
                <option value="58">58 mm</option>
              </select>
            </label>
            <label className="field"><span>IGV (puntos básicos, 1800 = 18%)</span><input value={get("tax.igv_bps")} onChange={(e) => set("tax.igv_bps", e.target.value)} inputMode="numeric" /></label>
          </div>
          <button type="button" className="primary-button" disabled={busy} onClick={() => saveKeys(["ticket.header", "ticket.footer", "ticket.width_mm", "tax.igv_bps"], "Ticket e impuestos")}>
            <Save size={16} /> Guardar ticket
          </button>
          <p className="field-hint">La impresión usa el controlador de Windows: instala tu impresora térmica 58/80 mm y elige «Imprimir ticket» en ventas.</p>
        </section>
      </div>
      ) : null}

      {canSettings ? (
      <section className="card">
        <div className="card-header"><div><h2>Facturación electrónica SUNAT</h2><p>Boletas y facturas se encolan y se envían al endpoint de tu proveedor autorizado (OSE/PSE).</p></div><ShieldCheck size={19} className="card-icon" /></div>
        <div className="form-grid sunat-form">
          <label className="field"><span>Proveedor</span><input value={get("sunat.provider")} onChange={(e) => set("sunat.provider", e.target.value)} placeholder="Ej. Nubefact, Efact, PSE…" /></label>
          <label className="field"><span>Entorno</span>
            <select value={get("sunat.environment") || "BETA"} onChange={(e) => set("sunat.environment", e.target.value)}>
              <option value="BETA">Beta / pruebas</option>
              <option value="PROD">Producción</option>
            </select>
          </label>
          <label className="field span-2"><span>Endpoint del proveedor (POST JSON)</span><input value={get("sunat.endpoint")} onChange={(e) => set("sunat.endpoint", e.target.value)} placeholder="https://proveedor.example/sunat/documento" /></label>
          <label className="field"><span>Token / credencial</span><input type="password" value={get("sunat.token")} onChange={(e) => set("sunat.token", e.target.value)} placeholder="Token del proveedor" autoComplete="off" /></label>
          <label className="field"><span>RUC emisor (por defecto, el de empresa)</span><input value={get("sunat.ruc")} onChange={(e) => set("sunat.ruc", e.target.value)} placeholder="20…" /></label>
          <label className="field"><span>Serie boleta</span><input value={get("sunat.series_boleta")} onChange={(e) => set("sunat.series_boleta", e.target.value)} /></label>
          <label className="field"><span>Serie factura</span><input value={get("sunat.series_factura")} onChange={(e) => set("sunat.series_factura", e.target.value)} /></label>
          <label className="check-field">
            <input type="checkbox" checked={get("sunat.enabled") === "1"} onChange={(e) => set("sunat.enabled", e.target.checked ? "1" : "0")} />
            <span>Envío automático activado</span>
          </label>
        </div>
        <button type="button" className="primary-button" disabled={busy} onClick={() => saveKeys(["sunat.provider", "sunat.environment", "sunat.endpoint", "sunat.token", "sunat.ruc", "sunat.series_boleta", "sunat.series_factura", "sunat.enabled"], "SUNAT")}>
          <Save size={16} /> Guardar SUNAT
        </button>
        <p className="field-hint">Sin endpoint configurado, cada boleta/factura queda en cola con estado «por configurar» y su payload puede exportarse. Al definir el endpoint, «Reintentar» envía el JSON y guarda la respuesta del proveedor.</p>

        <div className="table-wrap sunat-queue">
          <table className="data-table">
            <thead><tr><th>Comprobante</th><th>Fecha</th><th>Estado</th><th>Intentos</th><th>Mensaje</th><th /></tr></thead>
            <tbody>
              {sunatDocs.map((doc) => (
                <tr key={doc.id}>
                  <td><div className="code-cell"><strong>{doc.number}</strong><small>{doc.docType} · serie {doc.series}</small></div></td>
                  <td>{formatDate(doc.createdAt)}</td>
                  <td>
                    <span className={`badge ${doc.status === "ACCEPTED" ? "badge-teal" : doc.status === "QUEUED" ? "badge-amber" : doc.status === "VOIDED" || doc.status === "CREDIT_NOTE_REQUIRED" ? "badge-red" : "badge-slate"}`}>{sunatStatusLabel(doc.status)}</span>
                    {doc.creditNoteStatus ? (
                      <span className="badge badge-amber sunat-credit-chip">
                        NC: {creditStatusLabel(doc.creditNoteStatus)} ({doc.creditNoteAttempts})
                      </span>
                    ) : null}
                  </td>
                  <td>{doc.attempts}</td>
                  <td className="muted-cell sunat-message">{doc.providerMessage ?? "—"}</td>
                  <td className="align-right">
                    <div className="row-actions">
                      {doc.status !== "ACCEPTED" && doc.status !== "VOIDED" && doc.status !== "CREDIT_NOTE_REQUIRED" ? (
                        <button type="button" className="ghost-button tiny" disabled={busy} onClick={() => handleRetry(doc)}><RotateCcw size={14} /> Reintentar</button>
                      ) : null}
                      {doc.creditNoteStatus && doc.creditNoteStatus !== "ACCEPTED" ? (
                        <button type="button" className="ghost-button tiny" disabled={busy} onClick={() => handleRetryCredit(doc)}><RotateCcw size={14} /> Enviar nota de crédito</button>
                      ) : null}
                      <button type="button" className="ghost-button tiny" onClick={() => handleExportPayload(doc)}><FileJson size={14} /> JSON</button>
                      {doc.creditNoteStatus ? (
                        <button type="button" className="ghost-button tiny" onClick={() => handleExportCreditPayload(doc)}><FileJson size={14} /> JSON NC</button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {sunatDocs.length === 0 ? <tr><td colSpan={6}><p className="cash-empty">Aún no se emiten boletas ni facturas.</p></td></tr> : null}
            </tbody>
          </table>
        </div>
      </section>
      ) : null}

      {canSettings ? (
      <section className="card">
        <div className="card-header"><div><h2>Yape - QR para la pantalla del cliente</h2><p>El cliente ve su compra y escanea este QR pagando el total exacto.</p></div><QrCode size={19} className="card-icon" /></div>
        <div className="yape-settings-row">
          <div className="yape-settings-preview">
            {yapeQr ? (
              <img src={yapeQr} alt="Vista previa del QR de Yape" className="settings-yape-qr" />
            ) : (
              <div className="customer-yape-missing">
                <QrCode size={34} />
                <span>Sin QR configurado</span>
              </div>
            )}
          </div>
          <div className="yape-settings-fields">
            <label className="field"><span>Número de Yape (opcional, se muestra al cliente)</span>
              <input value={get("yape.phone")} onChange={(e) => set("yape.phone", e.target.value)} placeholder="9xx xxx xxx" />
            </label>
            <p className="field-hint">
              La imagen incluida por defecto es la de `qryape.jpeg`. Si tu QR cambia, elige la nueva imagen (PNG/JPG, máx. 5 MB):
              quedará guardada en esta computadora.
            </p>
            <div className="row-actions left">
              <input
                ref={yapeFileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                hidden
                onChange={(event) => void handleYapeFileChange(event)}
              />
              <button type="button" className="secondary-button" disabled={busy} onClick={() => yapeFileRef.current?.click()}>
                Elegir imagen del QR
              </button>
              {yapeQr ? (
                <button type="button" className="ghost-button danger" disabled={busy} onClick={handleClearYapeQr}>
                  <Trash2 size={15} /> Quitar QR
                </button>
              ) : null}
              <button type="button" className="primary-button" disabled={busy} onClick={() => saveKeys(["yape.phone"], "Número de Yape")}>
                <Save size={16} /> Guardar número
              </button>
            </div>
          </div>
        </div>
      </section>
      ) : null}

      <div className="settings-grid">
        {canUsers ? (
        <section className="card">
          <div className="card-header"><div><h2>Usuarios y roles</h2><p>Contraseñas Argon2id; el rol limita cada módulo.</p></div></div>
          <div className="movement-list">
            {users.map((user) => (
              <div className="movement-row" key={user.id}>
                <div className="movement-copy">
                  <strong>{user.fullName} <span className="muted-cell">({user.username})</span></strong>
                  <span>{user.roles.map(roleLabel).join(", ") || "Sin rol"}{user.lastLoginAt ? ` · último ingreso ${formatDate(user.lastLoginAt)}` : ""}</span>
                </div>
                <span className={`badge ${user.isActive ? "badge-teal" : "badge-slate"}`}>{user.isActive ? "Activo" : "Inactivo"}</span>
                <button type="button" className="ghost-button tiny danger" disabled={busy} onClick={() => handleToggleUser(user)}>
                  {user.isActive ? <Trash2 size={14} /> : null} {user.isActive ? "Desactivar" : "Activar"}
                </button>
              </div>
            ))}
            {users.length === 0 ? <p className="cash-empty">No se pudieron cargar los usuarios.</p> : null}
          </div>
          <div className="form-grid user-create">
            <label className="field"><span>Usuario</span><input value={newUsername} onChange={(e) => setNewUsername(e.target.value)} placeholder="jperez" /></label>
            <label className="field"><span>Nombre completo</span><input value={newFullName} onChange={(e) => setNewFullName(e.target.value)} placeholder="Juan Pérez" /></label>
            <label className="field"><span>Contraseña inicial</span><input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" /></label>
            <label className="field"><span>Rol</span>
              <select value={newRole} onChange={(e) => setNewRole(e.target.value)}>
                {ROLES.map((role) => <option key={role.code} value={role.code}>{role.label}</option>)}
              </select>
            </label>
          </div>
          <button type="button" className="primary-button" disabled={busy} onClick={handleCreateUser}>Crear usuario</button>
        </section>
        ) : null}

        <section className="card">
          <div className="card-header"><div><h2>Mi contraseña</h2><p>Cámbiala si el sistema marcó «debes cambiarla».</p></div><KeyRound size={19} className="card-icon" /></div>
          <div className="form-grid">
            <label className="field"><span>Contraseña actual</span><input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" /></label>
            <label className="field"><span>Contraseña nueva</span><input type="password" value={nextPassword} onChange={(e) => setNextPassword(e.target.value)} autoComplete="new-password" placeholder="Mínimo 6 caracteres" /></label>
          </div>
          <button type="button" className="primary-button" disabled={busy} onClick={handleChangePassword}>Cambiar contraseña</button>

          <h3 className="subsection-title pin-title">PIN de supervisor</h3>
          <p className="field-hint">
            Si eres Dueño o Administrador, fija un PIN numérico (4–8 dígitos): un cajero podrá anular una
            venta ingresándolo, sin que entregues tu contraseña. Queda registrado quién autorizó.
          </p>
          <div className="form-grid">
            <label className="field"><span>Tu contraseña actual</span><input type="password" value={pinPassword} onChange={(e) => setPinPassword(e.target.value)} autoComplete="current-password" /></label>
            <label className="field"><span>PIN nuevo</span><input type="password" inputMode="numeric" value={pinNew} onChange={(e) => setPinNew(e.target.value)} placeholder="4 a 8 dígitos" autoComplete="off" /></label>
          </div>
          <div className="row-actions left">
            <button type="button" className="secondary-button" disabled={busy} onClick={handleSetPin}>Establecer PIN</button>
            <button type="button" className="ghost-button danger" disabled={busy} onClick={handleClearPin}>Quitar PIN</button>
          </div>
        </section>
      </div>

      {canSettings || canUsers ? (
      <section className="card">
        <div className="card-header">
          <div><h2>Auditoría</h2><p>Operaciones sensibles registradas: anulaciones, PIN, caja, compras, precios y más.</p></div>
          <button type="button" className="secondary-button" onClick={() => loadAudit(auditQuery.trim())}>
            <RefreshCw size={15} /> Actualizar
          </button>
        </div>
        <div className="search-box">
          <Search size={18} />
          <input
            type="search"
            value={auditQuery}
            onChange={(e) => setAuditQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") loadAudit(auditQuery.trim());
            }}
            placeholder="Filtrar por acción, entidad o usuario (Enter para buscar)…"
            aria-label="Filtrar auditoría"
          />
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Fecha</th><th>Usuario</th><th>Acción</th><th>Entidad</th><th>Detalle</th></tr></thead>
            <tbody>
              {auditRows.map((row) => (
                <tr key={row.id}>
                  <td>{formatDate(row.createdAt)}</td>
                  <td>{row.userName ?? "—"}</td>
                  <td><span className="mono">{row.action}</span></td>
                  <td className="muted-cell">{row.entity}{row.entityId ? ` · ${row.entityId.slice(0, 8)}…` : ""}</td>
                  <td className="muted-cell audit-detail" title={row.afterJson ?? ""}>{row.afterJson ?? "—"}</td>
                </tr>
              ))}
              {auditRows.length === 0 ? <tr><td colSpan={5}><p className="cash-empty">Sin registros para este filtro.</p></td></tr> : null}
            </tbody>
          </table>
        </div>
      </section>
      ) : null}

      {canSettings ? (
      <section className="card">
        <div className="card-header"><div><h2>Respaldos de la base de datos</h2><p>Copias verificadas (VACUUM INTO) en la carpeta «backups» junto a la base.</p></div><Database size={19} className="card-icon" /></div>
        <div className="backup-actions">
          <button type="button" className="primary-button" disabled={busy} onClick={handleCreateBackup}><Download size={16} /> Crear respaldo ahora</button>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Archivo</th><th>Fecha</th><th className="align-right">Tamaño</th><th /></tr></thead>
            <tbody>
              {backups.map((backup) => (
                <tr key={backup.fileName}>
                  <td className="mono">{backup.fileName}</td>
                  <td>{formatDate(backup.createdAt)}</td>
                  <td className="align-right">{formatBytes(backup.sizeBytes)}</td>
                  <td className="align-right"><button type="button" className="ghost-button tiny danger" disabled={busy} onClick={() => handleRestore(backup)}>Restaurar</button></td>
                </tr>
              ))}
              {backups.length === 0 ? <tr><td colSpan={4}><p className="cash-empty">Aún no hay respaldos. Crea el primero antes de operar.</p></td></tr> : null}
            </tbody>
          </table>
        </div>
      </section>
      ) : null}
    </div>
  );
}

function roleLabel(code: string) {
  return ROLES.find((r) => r.code === code)?.label ?? code;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function creditStatusLabel(status: string) {
  switch (status) {
    case "QUEUED": return "En cola";
    case "ACCEPTED": return "Aceptada";
    case "REJECTED": return "Rechazada";
    case "CONFIG_ERROR": return "Por configurar";
    case "FAILED": return "Error de envío";
    default: return status;
  }
}

function sunatStatusLabel(status: string) {
  switch (status) {
    case "QUEUED": return "En cola";
    case "ACCEPTED": return "Aceptado";
    case "REJECTED": return "Rechazado";
    case "CONFIG_ERROR": return "Por configurar";
    case "FAILED": return "Error de envío";
    case "VOIDED": return "Anulado";
    case "CREDIT_NOTE_REQUIRED": return "Requiere nota de crédito";
    default: return status;
  }
}
