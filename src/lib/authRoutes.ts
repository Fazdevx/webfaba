import { cookies } from "next/headers";
import { getPool, getSetting, query, queryOne, setSetting } from "./db";
import {
  SESSION_COOKIE,
  loadUserInfo,
  signToken,
  verifyPassword,
  verifySupervisorPin,
} from "./auth";

export function jsonError(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

function loginKeys(username: string) {
  const normalized = username.trim().toLowerCase();
  return {
    attempts: `login.attempts.${normalized}`,
    locked: `login.locked_until.${normalized}`,
  };
}

async function checkLocked(username: string): Promise<void> {
  const pool = getPool();
  const { locked } = loginKeys(username);
  const untilText = await getSetting(pool, locked);
  if (!untilText.trim()) return;
  const until = new Date(untilText);
  if (!Number.isNaN(until.getTime()) && until > new Date()) {
    throw new Error(
      `Demasiados intentos fallidos para «${username}». Espera unos minutos e inténtalo de nuevo.`,
    );
  }
}

async function recordFailed(username: string): Promise<void> {
  const pool = getPool();
  const keys = loginKeys(username);
  const attempts = Number.parseInt(await getSetting(pool, keys.attempts), 10) || 0;
  const next = attempts + 1;
  if (next >= 5) {
    const until = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    await setSetting(pool, keys.locked, until);
    await setSetting(pool, keys.attempts, "0");
  } else {
    await setSetting(pool, keys.attempts, String(next));
  }
}

async function clearAttempts(username: string): Promise<void> {
  const pool = getPool();
  const keys = loginKeys(username);
  await pool.query("DELETE FROM settings WHERE key IN ($1,$2)", [keys.attempts, keys.locked]);
}

async function setSessionCookie(userId: string, request: Request): Promise<string> {
  const token = await signToken(userId);
  const secure =
    request.headers.get("x-forwarded-proto") === "https" ||
    process.env.COOKIE_SECURE === "1";
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure,
    maxAge: 7 * 24 * 60 * 60,
  });
  return token;
}

export async function handleLogin(request: Request) {
  const body = (await request.json().catch(() => ({}))) as any;
  const username = String(body.username ?? "").trim();
  const password = String(body.password ?? "");
  if (!username || !password) {
    return jsonError("Ingresa tu usuario y contraseña.", 400);
  }
  try {
    await checkLocked(username);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error); return jsonError(message, message.includes("Demasiados intentos") ? 429 : 500);
  }
  const pool = getPool();
  const user = await queryOne<any>(
    pool,
    "SELECT id, password_hash, is_active FROM users WHERE username ILIKE $1",
    [username],
  );
  if (!user) {
    await recordFailed(username).catch(() => undefined);
    return jsonError("Usuario o contraseña incorrectos.", 401);
  }
  if (Number(user.is_active) === 0) {
    return jsonError("Este usuario está desactivado. Pide ayuda al administrador.", 401);
  }
  if (!(await verifyPassword(user.password_hash, password))) {
    await recordFailed(username).catch(() => undefined);
    return jsonError("Usuario o contraseña incorrectos.", 401);
  }
  await clearAttempts(username).catch(() => undefined);
  await pool
    .query("UPDATE users SET last_login_at = now(), updated_at = now() WHERE id = $1", [user.id])
    .catch(() => undefined);
  const info = await loadUserInfo(pool, user.id);
  if (!info) return jsonError("No se pudo cargar la sesión.", 500);
  const token = await setSessionCookie(user.id, request);
  return Response.json({ user: info, token });
}

export async function handlePin(request: Request) {
  const body = (await request.json().catch(() => ({}))) as any;
  const pin = String(body.pin ?? "");
  const pseudoUser = "pin-supervisor";
  try {
    await checkLocked(pseudoUser);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error); return jsonError(message, message.includes("Demasiados intentos") ? 429 : 500);
  }
  const pool = getPool();
  const supervisor = await verifySupervisorPin(pool, pin);
  if (!supervisor) {
    await recordFailed(pseudoUser).catch(() => undefined);
    return jsonError(
      "El PIN de supervisor no es válido o ningún supervisor tiene PIN configurado.",
      401,
    );
  }
  await clearAttempts(pseudoUser).catch(() => undefined);
  await pool
    .query("UPDATE users SET last_login_at = now(), updated_at = now() WHERE id = $1", [
      supervisor.id,
    ])
    .catch(() => undefined);
  await query(
    pool,
    "INSERT INTO audit_log (id, user_id, action, entity, entity_id, after_json) VALUES (gen_random_uuid()::text,$1,'PIN_SUPERVISOR_LOGIN','user',$1,'{\"via\":\"pin\"}')",
    [supervisor.id],
  ).catch(() => undefined);
  const info = await loadUserInfo(pool, supervisor.id);
  if (!info) return jsonError("No se pudo cargar la sesión.", 500);
  const token = await setSessionCookie(supervisor.id, request);
  return Response.json({ user: info, token });
}

export async function handleLogout() {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
  return Response.json({ ok: true });
}
