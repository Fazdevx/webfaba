import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, HandCoins, Plus, RefreshCw, UserPlus, Users } from "lucide-react";
import { createCustomer, listCreditPayments, listCustomers, recordCreditPayment } from "../api";
import { formatDate, formatMoney, parseMoneyToCents } from "../format";
import type { CreditPaymentRow, CustomerRow } from "../types";

export function Customers() {
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [payments, setPayments] = useState<CreditPaymentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [newName, setNewName] = useState("");
  const [newDoc, setNewDoc] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newAddress, setNewAddress] = useState("");
  const [newLimit, setNewLimit] = useState("");

  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState("EFECTIVO");
  const [payNotes, setPayNotes] = useState("");

  const selected = customers.find((c) => c.id === selectedId) ?? null;

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    listCustomers()
      .then((rows) => {
        setCustomers(rows);
        setSelectedId((current) => current && rows.some((r) => r.id === current) ? current : (rows.find((r) => r.balanceCents > 0)?.id ?? rows[0]?.id ?? null));
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!selectedId) {
      setPayments([]);
      return;
    }
    listCreditPayments(selectedId).then(setPayments).catch(() => setPayments([]));
  }, [selectedId]);

  async function handleCreate() {
    if (!newName.trim()) {
      setError("El nombre del cliente es obligatorio.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createCustomer({
        name: newName.trim(),
        taxId: newDoc.trim() || null,
        phone: newPhone.trim() || null,
        email: newEmail.trim() || null,
        address: newAddress.trim() || null,
        creditLimitCents: parseMoneyToCents(newLimit),
      });
      setNotice(`Cliente ${created.name} creado.`);
      setNewName(""); setNewDoc(""); setNewPhone(""); setNewEmail(""); setNewAddress(""); setNewLimit("");
      load();
      setSelectedId(created.id);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handlePayment() {
    if (!selected) return;
    const amount = parseMoneyToCents(payAmount);
    if (amount <= 0) {
      setError("Ingresa el monto del pago.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await recordCreditPayment(selected.id, amount, payMethod, payNotes.trim() || undefined);
      setNotice(`Pago de ${formatMoney(amount)} registrado a ${selected.name}.`);
      setPayAmount("");
      setPayNotes("");
      load();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  const totalDebt = customers.reduce((sum, c) => sum + Math.max(c.balanceCents, 0), 0);

  return (
    <div className="page-stack">
      <section className="toolbar-card">
        <div>
          <h2 className="section-title"><HandCoins size={19} /> Fiado y clientes</h2>
          <p className="section-subtitle">Saldo por cobrar: <strong>{formatMoney(totalDebt)}</strong>. Los pagos reducen la deuda del cliente al instante.</p>
        </div>
        <button type="button" className="secondary-button" onClick={load} disabled={loading}>
          <RefreshCw size={16} className={loading ? "spin" : ""} /> Actualizar
        </button>
      </section>

      {error ? <div className="inline-alert"><AlertTriangle size={16} /><span>{error}</span></div> : null}
      {notice ? <div className="inline-alert success"><CheckCircle2 size={16} /><span>{notice}</span></div> : null}

      <div className="customers-grid">
        <section className="card">
          <div className="card-header"><div><h2>Clientes</h2><p>Ordenados por deuda descendente.</p></div><Users size={19} className="card-icon" /></div>
          <div className="customer-list">
            {customers.map((customer) => (
              <button
                type="button"
                key={customer.id}
                className={`customer-item${customer.id === selectedId ? " active" : ""}`}
                onClick={() => setSelectedId(customer.id)}
              >
                <span className="customer-item-copy">
                  <strong>{customer.name}</strong>
                  <small>
                    {[customer.taxId, customer.phone, customer.email, customer.address].filter(Boolean).join(" · ") || "Sin documento"}
                    {customer.creditLimitCents > 0 ? ` · límite ${formatMoney(customer.creditLimitCents)}` : " · sin límite"}
                  </small>
                </span>
                <span className={`customer-balance${customer.balanceCents > 0 ? " owed" : ""}`}>{formatMoney(customer.balanceCents)}</span>
              </button>
            ))}
            {!loading && customers.length === 0 ? (
              <div className="empty-state compact"><Users size={28} /><strong>Sin clientes</strong><p>Crea el primero o vende al fiado desde el POS.</p></div>
            ) : null}
          </div>

          <div className="customer-create">
            <h3><UserPlus size={16} /> Nuevo cliente</h3>
            <div className="form-grid">
              <label className="field span-2"><span>Nombre</span><input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Nombre completo o negocio" /></label>
              <label className="field"><span>DNI / RUC</span><input value={newDoc} onChange={(e) => setNewDoc(e.target.value)} placeholder="Documento" /></label>
              <label className="field"><span>Teléfono</span><input value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="Celular" /></label>
              <label className="field"><span>Correo</span><input value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="correo@ejemplo.com" /></label>
              <label className="field"><span>Dirección</span><input value={newAddress} onChange={(e) => setNewAddress(e.target.value)} placeholder="Dirección de entrega / facturación" /></label>
              <label className="field span-2"><span>Límite de crédito (S/, 0 = sin límite)</span><input type="text" inputMode="decimal" value={newLimit} onChange={(e) => setNewLimit(e.target.value)} placeholder="0.00" /></label>
            </div>
            <button type="button" className="primary-button" disabled={busy} onClick={() => void handleCreate()}><Plus size={16} /> Crear cliente</button>
          </div>
        </section>

        <section className="card">
          {selected ? (
            <>
              <div className="card-header">
                <div><h2>{selected.name}</h2><p>{selected.taxId ? `Documento ${selected.taxId}` : "Cliente de mostrador"}</p></div>
                <span className={`badge ${selected.balanceCents > 0 ? "badge-red" : "badge-teal"}`}>{selected.balanceCents > 0 ? "Con deuda" : "Al día"}</span>
              </div>
              <div className="cash-summary">
                <div className="cash-summary-row"><span>Fiado acumulado</span><strong>{formatMoney(selected.creditTotalCents)}</strong></div>
                <div className="cash-summary-row"><span>Pagos recibidos</span><strong>{formatMoney(selected.paymentsTotalCents)}</strong></div>
                <div className="cash-summary-row"><span>Saldo</span><strong>{formatMoney(selected.balanceCents)}</strong></div>
                <div className="cash-summary-row"><span>Límite</span><strong>{selected.creditLimitCents > 0 ? formatMoney(selected.creditLimitCents) : "Sin límite"}</strong></div>
              </div>
              {selected.balanceCents > 0 ? (
                <div className="purchase-pay-form">
                  <label className="field"><span>Monto (S/)</span>
                    <div className="money-input"><span>S/</span><input type="text" inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} placeholder="0.00" /></div>
                  </label>
                  <label className="field"><span>Medio</span>
                    <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                      <option value="EFECTIVO">Efectivo</option>
                      <option value="YAPE">Yape</option>
                      <option value="PLIN">Plin</option>
                      <option value="TARJETA">Tarjeta</option>
                      <option value="TRANSFERENCIA">Transferencia</option>
                    </select>
                  </label>
                  <label className="field"><span>Nota</span><input value={payNotes} onChange={(e) => setPayNotes(e.target.value)} placeholder="Pago parcial…" /></label>
                  <button type="button" className="primary-button" disabled={busy} onClick={() => void handlePayment()}>Registrar pago</button>
                </div>
              ) : null}
              <h3 className="subsection-title">Pagos recientes</h3>
              <div className="movement-list">
                {payments.length === 0 ? <p className="cash-empty">Este cliente aún no registra pagos de fiado.</p> : payments.map((payment) => (
                  <div className="movement-row" key={payment.id}>
                    <div className="movement-copy">
                      <strong>{payment.method}</strong>
                      <span>{formatDate(payment.createdAt)}{payment.notes ? ` · ${payment.notes}` : ""}</span>
                    </div>
                    <span className="movement-amount in">+{formatMoney(payment.amountCents)}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="empty-state compact"><HandCoins size={28} /><strong>Elige un cliente</strong><p>Selecciona un cliente para ver su saldo y registrar pagos.</p></div>
          )}
        </section>
      </div>
    </div>
  );
}
