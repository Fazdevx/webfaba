import { getPool } from "../../../lib/db";
import { sessionUser } from "../../../lib/auth";
import { jsonError } from "../../../lib/authRoutes";
import { importExcelBuffer } from "../../../lib/services/importer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const user = await sessionUser(getPool()).catch(() => null);
  if (!user) {
    return jsonError("Tu sesión expiró. Inicia sesión nuevamente.", 401);
  }
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return jsonError("Falta el archivo Excel.", 400);
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const summary = await importExcelBuffer(user, buffer, file.name);
    return Response.json(summary);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.includes("no tiene el permiso") ? 403 : 400;
    return jsonError(message, status);
  }
}
