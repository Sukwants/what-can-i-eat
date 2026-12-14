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
const AUTH_PICKUP_GRACE_MS = 60 * 1000; // 批准后至少保留 60 秒供机器人轮询领取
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
      (id, ticket_hash, state, status, user_id, expires_at, consumed_at, delivered_at, created_at)
     VALUES (?, ?, ?, 'pending', NULL, ?, NULL, NULL, ?)`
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
  status: "pending" | "approved" | "rejected" | "consumed";
  expiresAt: string;
  consumedAt: string | null;
  deliveredAt: string | null;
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
      `SELECT id, ticket_hash, state, status, expires_at, consumed_at, delivered_at, created_at
       FROM bot_auth_requests
       WHERE ticket_hash = ?`
    )
    .get(ticketHash) as
    | {
        id: string;
        ticket_hash: string;
        state: string;
        status: "pending" | "approved" | "rejected" | "consumed";
        expires_at: string;
        consumed_at: string | null;
        delivered_at: string | null;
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
    deliveredAt: row.delivered_at,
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

// ---- 授权页决策（拒绝 / 同意，不再主动回调） ----

export interface AuthorizeDecisionResult {
  ok: boolean;
  httpStatus: number;
  status: "approved" | "rejected" | "invalid";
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

/**
 * 用户在授权页点击同意：原子消费票据并标记为 approved，等待机器人轮询领取令牌。
 * 令牌在机器人首次轮询领取时即时生成，数据库仅持久化令牌哈希，不落盘明文令牌。
 */
export function approveAuthorizationRequest(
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

  const approved = withImmediateTransaction(db, () => {
    const res = db
      .prepare(
        `UPDATE bot_auth_requests
         SET status = 'approved', user_id = ?, consumed_at = ?
         WHERE ticket_hash = ? AND status = 'pending' AND expires_at > ?`
      )
      .run(user.id, now, ticketHash, now);
    return res.changes === 1;
  });

  if (!approved) {
    return {
      ok: false,
      httpStatus: 409,
      status: "invalid",
      message: "授权链接已使用、已拒绝或已过期，请回到 QQ 私聊重新发送 /login。",
    };
  }

  return {
    ok: true,
    httpStatus: 200,
    status: "approved",
    message: "授权已批准！请回到 QQ 私聊等待机器人自动完成绑定（约 3 秒内）。",
  };
}

// ---- 机器人轮询查询授权状态：GET /api/bot/v1/authorizations/{state} ----

export type AuthorizationPollResult =
  | { status: "pending"; expiresAt: string }
  | { status: "approved"; userId: string; accessToken: string; expiresAt: string }
  | { status: "rejected" }
  | { status: "expired" }
  | { status: "consumed" };

/**
 * 在事务内查询指定 state 的授权状态。
 * 若用户已批准且尚未领取，则原子签发 30 天随机 Bearer 令牌、仅持久化其哈希并标记为 consumed。
 */
export function pollAuthorizationByState(
  rawState: string,
  db: DatabaseSync = getDb()
): AuthorizationPollResult {
  const state = validateAuthState(rawState);

  return withImmediateTransaction(db, () => {
    const row = db
      .prepare(
        `SELECT id, status, user_id, expires_at, consumed_at, delivered_at
         FROM bot_auth_requests
         WHERE state = ?`
      )
      .get(state) as
      | {
          id: string;
          status: "pending" | "approved" | "rejected" | "consumed";
          user_id: string | null;
          expires_at: string;
          consumed_at: string | null;
          delivered_at: string | null;
        }
      | undefined;

    if (!row) {
      throw new BotApiError(404, "AUTH_NOT_FOUND", "授权请求不存在");
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();

    if (row.status === "consumed" || row.delivered_at !== null) {
      return { status: "consumed" as const };
    }

    if (row.status === "rejected") {
      return { status: "rejected" as const };
    }

    if (row.status === "pending") {
      if (row.expires_at <= now) {
        return { status: "expired" as const };
      }
      return { status: "pending" as const, expiresAt: row.expires_at };
    }

    // status === "approved" && delivered_at === null
    const expiresAtMs = Date.parse(row.expires_at);
    const consumedAtMs = row.consumed_at ? Date.parse(row.consumed_at) : nowMs;
    const pickupDeadlineMs = Math.max(
      expiresAtMs,
      consumedAtMs + AUTH_PICKUP_GRACE_MS
    );
    if (!row.user_id || nowMs > pickupDeadlineMs) {
      return { status: "expired" as const };
    }

    // 确认用户仍存在
    const userExists = db
      .prepare("SELECT id FROM users WHERE id = ?")
      .get(row.user_id);
    if (!userExists) {
      return { status: "expired" as const };
    }

    const accessToken = crypto.randomBytes(32).toString("base64url");
    const tokenHash = sha256Hex(accessToken);
    const tokenId = crypto.randomUUID();
    const tokenExpiresAt = new Date(nowMs + BOT_TOKEN_TTL_MS).toISOString();

    const claimed = db
      .prepare(
        `UPDATE bot_auth_requests
         SET status = 'consumed', delivered_at = ?
         WHERE id = ? AND status = 'approved' AND delivered_at IS NULL`
      )
      .run(now, row.id);
    if (claimed.changes !== 1) {
      return { status: "consumed" as const };
    }

    db.prepare(
      `INSERT INTO bot_tokens
        (id, user_id, token_hash, label, expires_at, revoked_at, created_at, last_used_at)
       VALUES (?, ?, ?, 'QQ 机器人', ?, NULL, ?, NULL)`
    ).run(tokenId, row.user_id, tokenHash, tokenExpiresAt, now);

    return {
      status: "approved" as const,
      userId: row.user_id,
      accessToken,
      expiresAt: tokenExpiresAt,
    };
  });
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
