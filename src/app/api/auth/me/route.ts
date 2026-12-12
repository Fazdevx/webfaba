import { cookies } from "next/headers";
import { getPool } from "../../../../lib/db";
import { SESSION_COOKIE, sessionUser } from "../../../../lib/auth";
import { jsonError } from "../../../../lib/authRoutes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const store = await cookies();
  if (!store.get(SESSION_COOKIE)?.value) {
    return jsonError("Tu sesión expiró. Inicia sesión nuevamente.", 401);
  }
  const user = await sessionUser(getPool()).catch(() => null);
  if (!user) {
    return jsonError("Tu sesión expiró. Inicia sesión nuevamente.", 401);
  }
  return Response.json(user);
}
