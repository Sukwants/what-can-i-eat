import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getDb } from "./db";
import type { UserPublic, UserRole } from "./types";
import { getUserRoundDefaults } from "./user-defaults";

export const SESSION_COOKIE_NAME = "eat_session";
const TEN_YEARS_SECONDS = 60 * 60 * 24 * 365 * 10;

interface SessionPayload {
  u: string;
  t: string;
}

function encodeSession(payload: SessionPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeSession(raw: string): SessionPayload | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (
      parsed &&
      typeof parsed.u === "string" &&
      typeof parsed.t === "string" &&
      parsed.u.length > 0 &&
      parsed.t.length > 0
    ) {
      return { u: parsed.u, t: parsed.t };
    }
  } catch {
    // invalid cookie
  }
  return null;
}

export function verifyCredentials(
  username: string,
  token: string
): UserPublic | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, username, role, region, created_at
       FROM users
       WHERE username = ? AND token = ?`
    )
    .get(username.trim(), token.trim()) as
    | {
        id: string;
        username: string;
        role: UserRole;
        region: string;
        created_at: string;
      }
    | undefined;

  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    region: row.region,
    createdAt: row.created_at,
    defaultConditions: getUserRoundDefaults(row.id, db),
  };
}

export async function getCurrentUser(): Promise<UserPublic | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!raw) return null;
  const payload = decodeSession(raw);
  if (!payload) return null;
  return verifyCredentials(payload.u, payload.t);
}

export function attachSessionCookie(
  response: NextResponse,
  username: string,
  token: string,
  isHttps: boolean
) {
  response.cookies.set(SESSION_COOKIE_NAME, encodeSession({ u: username, t: token }), {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps,
    path: "/",
    maxAge: TEN_YEARS_SECONDS,
  });
}

export function clearSessionCookie(response: NextResponse) {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

export async function requireUser(): Promise<
  { user: UserPublic; error: null } | { user: null; error: NextResponse }
> {
  const user = await getCurrentUser();
  if (!user) {
    return {
      user: null,
      error: NextResponse.json({ error: "请先登录" }, { status: 401 }),
    };
  }
  return { user, error: null };
}

export async function requireAdmin(): Promise<
  { user: UserPublic; error: null } | { user: null; error: NextResponse }
> {
  const result = await requireUser();
  if (result.error) return result;
  if (result.user.role !== "admin") {
    return {
      user: null,
      error: NextResponse.json({ error: "仅管理员可操作" }, { status: 403 }),
    };
  }
  return result;
}
