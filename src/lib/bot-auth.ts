import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { NextRequest } from "next/server";
import { getDb, withImmediateTransaction } from "./db";
import { BotApiError } from "./bot-http";
import type { BotTokenSummary, UserPublic, UserRole } from "./types";
import { getUserRoundDefaults } from "./user-defaults";

const HEX_64_LOWER_RE = /^[0-9a-f]{64}$/;
const TICKET_RE = /^[A-Za-z0-9_-]{32,128}$/;
const BEARER_RE = /^Bearer ([A-Za-z0-9._~-]{32,1024})$/;

const AUTH_TICKET_TTL_MS = 5 * 60 * 1000; // 5 分钟（规范建议 5 分钟，最多 10 分钟）
const BOT_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 天

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash("sha256").update(a, "utf8").digest();
  const digestB = crypto.createHash("sha256").update(b, "utf8").digest();
  return (
    crypto.timingSafeEqual(digestA, digestB) &&
    Buffer.byteLength(a, "utf8") === Buffer.byteLength(b, "utf8")
  );
}

export function getConfiguredBotSecret(): string {
  const secret = (process.env.SITE_SHARED_SECRET ?? "").trim();
  if (!HEX_64_LOWER_RE.test(secret)) {
    throw new BotApiError(
      500,
      "INTERNAL_ERROR",
      "服务端未正确配置 SITE_SHARED_SECRET"
    );
  }
  return secret;
}

export function getConfiguredBotCallbackUrl(): string {
  const url = (process.env.BOT_CALLBACK_URL ?? "").trim();
  if (!url) {
    throw new BotApiError(
      500,
      "INTERNAL_ERROR",
      "服务端未配置 BOT_CALLBACK_URL"
    );
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("unsupported protocol");
    }
  } catch {
    throw new BotApiError(
      500,
      "INTERNAL_ERROR",
      "服务端 BOT_CALLBACK_URL 格式无效"
    );
  }
  return url;
}

/**
 * 校验 X-Bot-Secret（恒定时间比较），返回客户端标识用于幂等隔离。
 */
export function verifyBotSecret(req: NextRequest): string {
  const expected = getConfiguredBotSecret();
  const provided = req.headers.get("x-bot-secret") ?? "";
  if (!provided || !constantTimeStringEqual(provided, expected)) {
    throw new BotApiError(401, "BOT_UNAUTHORIZED", "机器人共享密钥无效");
  }
  return `bot:${sha256Hex(expected).slice(0, 16)}`;
}

export interface AuthenticatedBotUser {
  tokenId: string;
  user: UserPublic;
}

/**
 * 校验 Authorization: Bearer <accessToken>，查找对应网站账号。
 */
export function authenticateBotToken(
  req: NextRequest,
  db: DatabaseSync = getDb()
): AuthenticatedBotUser {
  const header = req.headers.get("authorization") ?? "";
  const match = BEARER_RE.exec(header.trim());
  if (!match) {
    throw new BotApiError(401, "TOKEN_INVALID", "用户授权令牌无效或缺失");
  }

  const tokenHash = sha256Hex(match[1]);
  const now = new Date().toISOString();

  const row = db
    .prepare(
      `SELECT bt.id as token_id, bt.expires_at, bt.revoked_at,
              u.id as user_id, u.username, u.role, u.region, u.created_at
       FROM bot_tokens bt
       JOIN users u ON u.id = bt.user_id
       WHERE bt.token_hash = ?`
    )
    .get(tokenHash) as
    | {
        token_id: string;
        expires_at: string;
        revoked_at: string | null;
        user_id: string;
        username: string;
        role: UserRole;
        region: string;
        created_at: string;
      }
    | undefined;

  if (!row || row.revoked_at !== null || row.expires_at <= now) {
    throw new BotApiError(401, "TOKEN_INVALID", "用户授权令牌无效或已过期");
  }

  db.prepare("UPDATE bot_tokens SET last_used_at = ? WHERE id = ?").run(
    now,
    row.token_id
  );

  return {
    tokenId: row.token_id,
    user: {
      id: row.user_id,
      username: row.username,
      role: row.role,
      region: row.region,
      createdAt: row.created_at,
      defaultConditions: getUserRoundDefaults(row.user_id, db),
    },
  };
}

/**
 * 撤销指定机器人令牌。
 */
export function revokeBotTokenById(
  tokenId: string,
  db: DatabaseSync = getDb()
): boolean {
  const now = new Date().toISOString();
  const res = db
    .prepare(
      "UPDATE bot_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL"
    )
    .run(now, tokenId);
  return res.changes > 0;
}

export function resolvePublicOrigin(req: NextRequest): string {
  const configured = (process.env.SITE_PUBLIC_ORIGIN ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (configured) return configured;

  const proto =
    req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    req.nextUrl.protocol.replace(/:$/, "") ||
    "https";
  const host =
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    req.headers.get("host")?.trim() ||
    req.nextUrl.host;

  return `${proto}://${host}`;
}

export function validateAuthState(value: unknown): string {
  if (typeof value !== "string" || !HEX_64_LOWER_RE.test(value)) {
    throw new BotApiError(
      400,
      "INVALID_REQUEST",
      "state 必须为 64 位小写十六进制字符串"
    );
  }
  return value;
}

export function isValidTicketFormat(ticket: string): boolean {
  return TICKET_RE.test(ticket);
}

/**
 * 在当前事务内创建一次性授权请求并返回授权页 URL。
 */
export function createAuthorizationRequestInTx(
  db: DatabaseSync,
  state: string,
  origin: string
): { authorizationUrl: string; expiresAt: string } {
  const validState = validateAuthState(state);
  const existing = db
    .prepare("SELECT id FROM bot_auth_requests WHERE state = ?")
    .get(validState);
  if (existing) {
    throw new BotApiError(
      409,
      "IDEMPOTENCY_CONFLICT",
      "该授权状态已被使用，请重新发起登录"
    );
  }

  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + AUTH_TICKET_TTL_MS).toISOString();

  // 32 字节随机数做无填充 base64url 编码（43 字符）
  const ticket = crypto.randomBytes(32).toString("base64url");
  const ticketHash = sha256Hex(ticket);
  const id = crypto.randomUUID();

  db.prepare(
    `INSERT INTO bot_auth_requests
      (id, ticket_hash, state, status, user_id, expires_at, consumed_at, created_at)
     VALUES (?, ?, ?, 'pending', NULL, ?, NULL, ?)`
  ).run(id, ticketHash, validState, expiresAt, createdAt);

  return {
    authorizationUrl: `${origin.replace(/\/+$/, "")}/bot/authorize/${ticket}`,
    expiresAt,
  };
}

export interface AuthRequestRecord {
  id: string;
  ticketHash: string;
  state: string;
  status: "pending" | "approved" | "rejected" | "failed";
  expiresAt: string;
  consumedAt: string | null;
  createdAt: string;
  isExpired: boolean;
}

/** 只读查询一次性授权票据，绝不消耗票据。 */
export function getAuthorizationRequestByTicket(
  ticket: string,
  db: DatabaseSync = getDb()
): AuthRequestRecord | null {
  if (!isValidTicketFormat(ticket)) return null;
  const ticketHash = sha256Hex(ticket);
  const row = db
    .prepare(
      `SELECT id, ticket_hash, state, status, expires_at, consumed_at, created_at
       FROM bot_auth_requests
       WHERE ticket_hash = ?`
    )
    .get(ticketHash) as
    | {
        id: string;
        ticket_hash: string;
        state: string;
        status: "pending" | "approved" | "rejected" | "failed";
        expires_at: string;
        consumed_at: string | null;
        created_at: string;
      }
    | undefined;

  if (!row) return null;
  const now = new Date().toISOString();
  return {
    id: row.id,
    ticketHash: row.ticket_hash,
    state: row.state,
    status: row.status,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at,
    createdAt: row.created_at,
    isExpired: row.expires_at <= now,
  };
}

// ---- CSRF 令牌（绑定当前网站会话用户 + 授权票据） ----

function getOrCreateCsrfSecret(db: DatabaseSync = getDb()): string {
  const row = db
    .prepare("SELECT value FROM meta WHERE key = 'bot_auth_csrf_secret'")
    .get() as { value: string } | undefined;
  if (row?.value) return row.value;

  const secret = crypto.randomBytes(32).toString("hex");
  db.prepare(
    "INSERT OR IGNORE INTO meta (key, value) VALUES ('bot_auth_csrf_secret', ?)"
  ).run(secret);

  const reread = db
    .prepare("SELECT value FROM meta WHERE key = 'bot_auth_csrf_secret'")
    .get() as { value: string };
  return reread.value;
}

export function computeAuthCsrfToken(
  userId: string,
  ticketHash: string,
  db: DatabaseSync = getDb()
): string {
  const secret = getOrCreateCsrfSecret(db);
  return crypto
    .createHmac("sha256", secret)
    .update(`bot-auth-csrf:${userId}:${ticketHash}`, "utf8")
    .digest("hex");
}

export function verifyAuthCsrfToken(
  userId: string,
  ticketHash: string,
  provided: string,
  db: DatabaseSync = getDb()
): boolean {
  if (!provided) return false;
  const expected = computeAuthCsrfToken(userId, ticketHash, db);
  return constantTimeStringEqual(provided, expected);
}

// ---- 服务端回调交付：网站 → 机器人 POST /auth/callback ----

export interface BotGrantPayload {
  state: string;
  accessToken: string;
  expiresAt: string;
}

export function signCallbackBody(
  body: string,
  timestampSeconds: string,
  secretHex: string
): string {
  return crypto
    .createHmac("sha256", Buffer.from(secretHex, "hex"))
    .update(`${timestampSeconds}.`)
    .update(body, "utf8")
    .digest("hex");
}

export type DeliverGrantFetcher = (
  url: string,
  init: RequestInit
) => Promise<Response>;

export async function deliverGrant(
  grant: BotGrantPayload,
  options?: {
    callbackUrl?: string;
    secretHex?: string;
    fetcher?: DeliverGrantFetcher;
  }
): Promise<{ status: number; okBody: boolean }> {
  const callbackUrl = options?.callbackUrl ?? getConfiguredBotCallbackUrl();
  const secretHex = options?.secretHex ?? getConfiguredBotSecret();
  const fetcher = options?.fetcher ?? fetch;

  // 请求体严格限 state、accessToken、expiresAt 三项
  const body = JSON.stringify({
    state: grant.state,
    accessToken: grant.accessToken,
    expiresAt: grant.expiresAt,
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = signCallbackBody(body, ts, secretHex);

  const response = await fetcher(callbackUrl, {
    method: "POST",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: {
      "Content-Type": "application/json",
      "X-Bot-Timestamp": ts,
      "X-Bot-Signature": sig,
    },
  });

  let okBody = false;
  if (response.status === 200) {
    try {
      const data = (await response.json()) as { ok?: unknown };
      okBody = data?.ok === true;
    } catch {
      okBody = false;
    }
  }
  return { status: response.status, okBody };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface AuthorizeDecisionResult {
  ok: boolean;
  httpStatus: number;
  status: "approved" | "rejected" | "failed" | "invalid";
  message: string;
}

export function rejectAuthorizationRequest(
  ticket: string,
  user: UserPublic,
  db: DatabaseSync = getDb()
): AuthorizeDecisionResult {
  if (!isValidTicketFormat(ticket)) {
    return {
      ok: false,
      httpStatus: 400,
      status: "invalid",
      message: "授权链接无效",
    };
  }
  const ticketHash = sha256Hex(ticket);
  const now = new Date().toISOString();

  const updated = withImmediateTransaction(db, () => {
    const res = db
      .prepare(
        `UPDATE bot_auth_requests
         SET status = 'rejected', user_id = ?, consumed_at = ?
         WHERE ticket_hash = ? AND status = 'pending' AND expires_at > ?`
      )
      .run(user.id, now, ticketHash, now);
    return res.changes === 1;
  });

  if (!updated) {
    return {
      ok: false,
      httpStatus: 409,
      status: "invalid",
      message: "授权链接已使用、已拒绝或已过期",
    };
  }

  return {
    ok: true,
    httpStatus: 200,
    status: "rejected",
    message: "已拒绝此次授权请求，不会向机器人签发令牌。",
  };
}

export async function approveAuthorizationRequest(
  ticket: string,
  user: UserPublic,
  options?: {
    db?: DatabaseSync;
    callbackUrl?: string;
    secretHex?: string;
    fetcher?: DeliverGrantFetcher;
    retryBackoffsMs?: number[];
  }
): Promise<AuthorizeDecisionResult> {
  const db = options?.db ?? getDb();
  if (!isValidTicketFormat(ticket)) {
    return {
      ok: false,
      httpStatus: 400,
      status: "invalid",
      message: "授权链接无效",
    };
  }

  // 在消耗票据前检查服务端回调配置，避免因配置缺失白白消耗有效票据
  let callbackUrl: string;
  let secretHex: string;
  try {
    callbackUrl = options?.callbackUrl ?? getConfiguredBotCallbackUrl();
    secretHex = options?.secretHex ?? getConfiguredBotSecret();
  } catch {
    return {
      ok: false,
      httpStatus: 500,
      status: "failed",
      message: "服务端尚未完成机器人回调配置，请联系管理员。",
    };
  }

  const ticketHash = sha256Hex(ticket);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();

  // 独立、可撤销、限机器人房间功能使用的随机 Bearer 令牌（30 天有效期）
  const accessToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(accessToken);
  const tokenId = crypto.randomUUID();
  const tokenExpiresAt = new Date(nowMs + BOT_TOKEN_TTL_MS).toISOString();

  const consumed = withImmediateTransaction(db, () => {
    const row = db
      .prepare(
        `SELECT id, state, status, expires_at
         FROM bot_auth_requests
         WHERE ticket_hash = ?`
      )
      .get(ticketHash) as
      | {
          id: string;
          state: string;
          status: string;
          expires_at: string;
        }
      | undefined;

    if (!row || row.status !== "pending" || row.expires_at <= now) {
      return null;
    }

    const res = db
      .prepare(
        `UPDATE bot_auth_requests
         SET status = 'approved', user_id = ?, consumed_at = ?
         WHERE id = ? AND status = 'pending' AND expires_at > ?`
      )
      .run(user.id, now, row.id, now);
    if (res.changes !== 1) return null;

    db.prepare(
      `INSERT INTO bot_tokens
        (id, user_id, token_hash, label, expires_at, revoked_at, created_at, last_used_at)
       VALUES (?, ?, ?, 'QQ 机器人', ?, NULL, ?, NULL)`
    ).run(tokenId, user.id, tokenHash, tokenExpiresAt, now);

    return {
      requestId: row.id,
      state: row.state,
      authExpiresAtMs: Date.parse(row.expires_at),
    };
  });

  if (!consumed) {
    return {
      ok: false,
      httpStatus: 409,
      status: "invalid",
      message: "授权链接已使用、已拒绝或已过期，请回到 QQ 私聊重新发送 /login。",
    };
  }

  const grant: BotGrantPayload = {
    state: consumed.state,
    accessToken,
    expiresAt: tokenExpiresAt,
  };

  const backoffs = options?.retryBackoffsMs ?? [400, 1200];
  let lastStatus: number | null = null;
  let succeeded = false;

  for (let attempt = 0; attempt <= backoffs.length; attempt++) {
    if (attempt > 0) {
      const waitMs = backoffs[attempt - 1];
      if (Date.now() + waitMs >= consumed.authExpiresAtMs) {
        break;
      }
      await sleep(waitMs);
      if (Date.now() >= consumed.authExpiresAtMs) {
        break;
      }
    }

    try {
      const res = await deliverGrant(grant, {
        callbackUrl,
        secretHex,
        fetcher: options?.fetcher,
      });
      lastStatus = res.status;

      if (res.status === 200 && res.okBody) {
        succeeded = true;
        break;
      }
      if (res.status === 400 || res.status === 401 || res.status === 409) {
        break;
      }
      // 5xx 或非预期响应在授权窗口内重试同一三项内容
    } catch {
      lastStatus = null;
      // 超时 / 网络错误在授权窗口内重试同一三项内容
    }
  }

  if (succeeded) {
    return {
      ok: true,
      httpStatus: 200,
      status: "approved",
      message: "绑定成功！请回到 QQ 私聊发送 /status 确认绑定状态。",
    };
  }

  // 交付失败：撤销未交付的令牌并标记授权失败
  withImmediateTransaction(db, () => {
    const failedAt = new Date().toISOString();
    db.prepare(
      "UPDATE bot_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL"
    ).run(failedAt, tokenId);
    db.prepare(
      "UPDATE bot_auth_requests SET status = 'failed' WHERE id = ?"
    ).run(consumed.requestId);
  });

  if (lastStatus === 409) {
    return {
      ok: false,
      httpStatus: 409,
      status: "failed",
      message:
        "授权状态已过期、未知或已被新请求替换，本次令牌已自动撤销。请回到 QQ 私聊重新发送 /login。",
    };
  }
  if (lastStatus === 400 || lastStatus === 401) {
    return {
      ok: false,
      httpStatus: 502,
      status: "failed",
      message:
        "机器人回调签名或时钟校验失败，本次令牌已自动撤销。请联系管理员检查配置。",
    };
  }
  return {
    ok: false,
    httpStatus: 502,
    status: "failed",
    message:
      "无法将授权结果同步至机器人，本次令牌已自动撤销。请稍后回到 QQ 私聊重新发送 /login。",
  };
}

// ---- 已授权机器人令牌管理（供网站「我的」使用） ----

export function listUserBotTokens(
  userId: string,
  db: DatabaseSync = getDb()
): BotTokenSummary[] {
  const now = new Date().toISOString();
  const rows = db
    .prepare(
      `SELECT id, label, created_at, expires_at, last_used_at
       FROM bot_tokens
       WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
       ORDER BY created_at DESC`
    )
    .all(userId, now) as Array<{
    id: string;
    label: string;
    created_at: string;
    expires_at: string;
    last_used_at: string | null;
  }>;

  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    lastUsedAt: r.last_used_at,
  }));
}

export function revokeUserBotToken(
  userId: string,
  tokenId: string,
  db: DatabaseSync = getDb()
): boolean {
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `UPDATE bot_tokens
       SET revoked_at = ?
       WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
    )
    .run(now, tokenId, userId);
  return res.changes > 0;
}
