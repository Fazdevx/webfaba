import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { query, queryOne, type Queryable } from "./db";
import type { UserInfo } from "../types";

export const ROLE_PERMISSIONS: Record<string, string[]> = {
  OWNER: [
    "sales.create",
    "sales.void",
    "inventory.manage",
    "purchases.manage",
    "cash.manage",
    "users.manage",
    "reports.view",
    "settings.manage",
  ],
  ADMIN: [
    "sales.create",
    "sales.void",
    "inventory.manage",
    "purchases.manage",
    "cash.manage",
    "reports.view",
    "settings.manage",
  ],
  CASHIER: ["sales.create", "cash.manage"],
};

const ALL_PERMISSIONS = ROLE_PERMISSIONS.OWNER;

export function hasPermission(user: UserInfo | null, permission: string): boolean {
  if (!user) return false;
  if (user.roles.includes("OWNER")) return true;
  return user.permissions.includes(permission);
}

export function requirePermission(user: UserInfo, permission: string): void {
  if (!hasPermission(user, permission)) {
    throw new Error(`Tu usuario no tiene el permiso «${permission}» para esta operación.`);
  }
}

export function requireAnyPermission(user: UserInfo, permissions: string[]): void {
  if (!permissions.some((permission) => hasPermission(user, permission))) {
    throw new Error(
      `Tu usuario no tiene permiso para esta operación (se requiere: ${permissions.join(" o ")}).`,
    );
  }
}

export async function loadUserInfo(q: Queryable, userId: string): Promise<UserInfo | null> {
  const user = await queryOne<any>(
    q,
    "SELECT id, username, full_name, must_change_password FROM users WHERE id = $1 AND is_active = 1",
    [userId],
  );
  if (!user) return null;
  const roleRows = await query<{ code: string }>(
    q,
    `SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 ORDER BY r.code`,
    [userId],
  );
  const roles = roleRows.map((row) => row.code);
  const permissions = [
    ...new Set(roles.flatMap((role) => ROLE_PERMISSIONS[role] ?? [])),
  ];
  if (roles.includes("OWNER")) {
    for (const permission of ALL_PERMISSIONS) {
      if (!permissions.includes(permission)) permissions.push(permission);
    }
  }
  return {
    id: user.id,
    username: user.username,
    fullName: user.full_name,
    roles,
    permissions,
    mustChangePassword: user.must_change_password !== 0,
  };
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await bcrypt.compare(password, hash);
  } catch {
    return false;
  }
}

function jwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET || process.env.DATABASE_URL || "fabamarket-dev-secret";
  return new TextEncoder().encode(secret);
}

export async function signToken(userId: string): Promise<string> {
  return new SignJWT({ sub: userId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(jwtSecret());
}

export async function verifyTokenValue(token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, jwtSecret());
    return typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}

export const SESSION_COOKIE = "fabamarket_token";

export async function sessionUser(q: Queryable): Promise<UserInfo | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value ?? "";
  if (!token) return null;
  const userId = await verifyTokenValue(token);
  if (!userId) return null;
  return loadUserInfo(q, userId);
}

export async function verifySupervisorPin(
  q: Queryable,
  pin: string,
): Promise<{ id: string; fullName: string } | null> {
  const clean = pin.trim();
  if (!clean) return null;
  const rows = await query<any>(
    q,
    `SELECT DISTINCT u.id, u.full_name, u.pin_hash
     FROM users u
     JOIN user_roles ur ON ur.user_id = u.id
     JOIN roles r ON r.id = ur.role_id
     WHERE u.is_active = 1 AND u.pin_hash IS NOT NULL AND r.code IN ('OWNER', 'ADMIN')`,
  );
  for (const row of rows) {
    if (await verifyPassword(row.pin_hash, clean)) {
      return { id: row.id, fullName: row.full_name };
    }
  }
  return null;
}
