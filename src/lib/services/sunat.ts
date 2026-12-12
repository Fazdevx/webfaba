import { getPool, getSetting, query, queryOne, type Queryable } from "../db";
import { requirePermission } from "../auth";
import type { SunatDocRow, SunatRetrySummary, UserInfo } from "../../types";

async function sunatRow(q: Queryable, id: string): Promise<SunatDocRow | null> {
  const row = await queryOne<any>(
    q,
    `SELECT id, sale_id, doc_type, series, number, status, provider_message, attempts,
            credit_note_status, credit_note_attempts, created_at, updated_at
     FROM sunat_documents WHERE id = $1`,
    [id],
  );
  if (!row) return null;
  return {
    id: row.id,
    saleId: row.sale_id,
    docType: row.doc_type,
    series: row.series,
    number: row.number,
    status: row.status,
    providerMessage: row.provider_message,
    attempts: Number(row.attempts),
    creditNoteStatus: row.credit_note_status,
    creditNoteAttempts: Number(row.credit_note_attempts ?? 0),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function listSunatDocuments(
  q: Queryable,
  user: UserInfo,
  limitArg: number | null,
): Promise<SunatDocRow[]> {
  requirePermission(user, "settings.manage");
  const limit = Math.min(200, Math.max(1, limitArg ?? 50));
  const rows = await query<any>(
    q,
    `SELECT id, sale_id, doc_type, series, number, status, provider_message, attempts,
            credit_note_status, credit_note_attempts, created_at, updated_at
     FROM sunat_documents ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
  return rows.map((row) => ({
    id: row.id,
    saleId: row.sale_id,
    docType: row.doc_type,
    series: row.series,
    number: row.number,
    status: row.status,
    providerMessage: row.provider_message,
    attempts: Number(row.attempts),
    creditNoteStatus: row.credit_note_status,
    creditNoteAttempts: Number(row.credit_note_attempts ?? 0),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
}

export async function getSunatPayload(
  q: Queryable,
  user: UserInfo,
  documentId: string,
): Promise<string> {
  requirePermission(user, "settings.manage");
  const row = await queryOne<any>(q, "SELECT payload_json FROM sunat_documents WHERE id = $1", [documentId]);
  if (!row) throw new Error("El documento no existe.");
  return row.payload_json;
}

export async function getSunatCreditPayload(
  q: Queryable,
  user: UserInfo,
  documentId: string,
): Promise<string> {
  requirePermission(user, "settings.manage");
  const row = await queryOne<any>(
    q,
    "SELECT credit_note_payload FROM sunat_documents WHERE id = $1",
    [documentId],
  );
  if (!row?.credit_note_payload) {
    throw new Error("Este documento no tiene nota de crédito generada.");
  }
  return row.credit_note_payload;
}

async function postEnvelope(
  endpoint: string,
  token: string,
  envelope: unknown,
): Promise<{ status: string; message: string; body: string }> {
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token.trim() ? { Authorization: `Bearer ${token.trim()}` } : {}),
      },
      body: JSON.stringify(envelope),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    const trimmed = text.slice(0, 2000);
    if (response.ok) {
      return {
        status: "ACCEPTED",
        message: `Aceptado por el proveedor (HTTP ${response.status}).`,
        body: trimmed,
      };
    }
    return {
      status: "REJECTED",
      message: `El proveedor respondió HTTP ${response.status}.`,
      body: trimmed,
    };
  } catch (error) {
    return {
      status: "FAILED",
      message: `Error de conexión con el proveedor: ${error instanceof Error ? error.message : String(error)}`,
      body: "",
    };
  }
}

async function sunatContext(q: Queryable) {
  const endpoint = (await getSetting(q, "sunat.endpoint")).trim();
  const token = await getSetting(q, "sunat.token");
  let ruc = (await getSetting(q, "sunat.ruc")).trim();
  if (!ruc) ruc = await getSetting(q, "company.tax_id");
  const provider = await getSetting(q, "sunat.provider");
  return { endpoint, token, ruc, provider };
}

export async function retrySunatDocument(
  q: Queryable,
  documentId: string,
): Promise<SunatDocRow> {
  const row = await queryOne<any>(
    q,
    "SELECT payload_json, attempts, status, doc_type, number FROM sunat_documents WHERE id = $1",
    [documentId],
  );
  if (!row) throw new Error("El documento no existe.");
  if (row.status === "ACCEPTED") throw new Error("Este comprobante ya fue aceptado por SUNAT.");
  if (row.status === "VOIDED") throw new Error("Este comprobante fue anulado localmente.");

  const attempts = Number(row.attempts) + 1;
  const { endpoint, token, ruc, provider } = await sunatContext(q);
  if (!endpoint) {
    const message =
      "Proveedor SUNAT no configurado. Define sunat.endpoint en Configuración → SUNAT y vuelve a intentar.";
    await q.query(
      "UPDATE sunat_documents SET status='CONFIG_ERROR', provider_message=$1, provider_response=$1, attempts=$2, updated_at=now() WHERE id=$3",
      [message, attempts, documentId],
    );
    return (await sunatRow(q, documentId))!;
  }
  let payload: any = {};
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    payload = {};
  }
  const result = await postEnvelope(endpoint, token, {
    ruc,
    provider,
    docType: row.doc_type,
    number: row.number,
    document: payload,
  });
  await q.query(
    "UPDATE sunat_documents SET status=$1, provider_message=$2, provider_response=$3, attempts=$4, updated_at=now() WHERE id=$5",
    [result.status, result.message, result.body, attempts, documentId],
  );
  return (await sunatRow(q, documentId))!;
}

export async function retrySunatCreditNote(
  q: Queryable,
  documentId: string,
): Promise<SunatDocRow> {
  const row = await queryOne<any>(
    q,
    "SELECT credit_note_payload, credit_note_attempts, credit_note_status, number FROM sunat_documents WHERE id = $1",
    [documentId],
  );
  if (!row) throw new Error("El documento no existe.");
  if (!row.credit_note_payload) {
    throw new Error("Este comprobante no tiene una nota de crédito generada.");
  }
  if (row.credit_note_status === "ACCEPTED") {
    throw new Error("La nota de crédito ya fue aceptada por SUNAT.");
  }
  const attempts = Number(row.credit_note_attempts) + 1;
  const { endpoint, token, ruc, provider } = await sunatContext(q);
  if (!endpoint) {
    const message =
      "Proveedor SUNAT no configurado. Define sunat.endpoint en Configuración → SUNAT y vuelve a intentar.";
    await q.query(
      "UPDATE sunat_documents SET credit_note_status='CONFIG_ERROR', credit_note_response=$1, credit_note_attempts=$2, updated_at=now() WHERE id=$3",
      [message, attempts, documentId],
    );
    return (await sunatRow(q, documentId))!;
  }
  let payload: any = {};
  try {
    payload = JSON.parse(row.credit_note_payload);
  } catch {
    payload = {};
  }
  const result = await postEnvelope(endpoint, token, {
    ruc,
    provider,
    docType: "NOTA_CREDITO",
    number: row.number,
    document: payload,
  });
  await q.query(
    "UPDATE sunat_documents SET credit_note_status=$1, credit_note_response=$2, credit_note_attempts=$3, updated_at=now() WHERE id=$4",
    [result.status, result.message, result.body, attempts, documentId],
  );
  return (await sunatRow(q, documentId))!;
}

export async function retryPendingSunat(
  q: Queryable,
  limitArg: number,
): Promise<SunatRetrySummary> {
  const endpoint = await getSetting(q, "sunat.endpoint");
  if (!endpoint.trim()) {
    return { attempted: 0, accepted: 0, failed: 0 };
  }
  const limit = Math.min(50, Math.max(1, limitArg));
  let attempted = 0;
  let accepted = 0;
  let failed = 0;

  const docIds = await query<{ id: string }>(
    q,
    `SELECT id FROM sunat_documents
     WHERE status IN ('QUEUED','CONFIG_ERROR','FAILED')
     ORDER BY created_at ASC LIMIT $1`,
    [limit],
  );
  for (const { id } of docIds) {
    attempted += 1;
    try {
      const row = await retrySunatDocument(q, id);
      if (row.status === "ACCEPTED") accepted += 1;
      else failed += 1;
    } catch {
      failed += 1;
    }
  }

  const creditIds = await query<{ id: string }>(
    q,
    `SELECT id FROM sunat_documents WHERE credit_note_status = 'QUEUED' ORDER BY updated_at ASC LIMIT $1`,
    [limit],
  );
  for (const { id } of creditIds) {
    attempted += 1;
    try {
      const row = await retrySunatCreditNote(q, id);
      if (row.creditNoteStatus === "ACCEPTED") accepted += 1;
      else failed += 1;
    } catch {
      failed += 1;
    }
  }

  return { attempted, accepted, failed };
}

/** Envío automático tras una venta (sin bloquear el cobro). */
export async function maybeAutoSendSunatForSale(saleId: string): Promise<void> {
  try {
    const q = getPool();
    const enabled = await getSetting(q, "sunat.enabled");
    const endpoint = await getSetting(q, "sunat.endpoint");
    if (enabled.trim() !== "1" || !endpoint.trim()) return;
    const row = await queryOne<{ id: string }>(
      q,
      "SELECT id FROM sunat_documents WHERE sale_id = $1",
      [saleId],
    );
    if (row) {
      await retrySunatDocument(q, row.id);
    }
  } catch {
    // Best-effort: el reintento al abrir la app cubrirá pendientes.
  }
}
