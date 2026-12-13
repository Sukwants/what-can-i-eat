import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { NextRequest, NextResponse } from "next/server";
import { RoomServiceError } from "./room-service";

export type BotErrorCode =
  | "INVALID_REQUEST"
  | "INVALID_GROUPS"
  | "BOT_UNAUTHORIZED"
  | "TOKEN_INVALID"
  | "FORBIDDEN"
  | "NOT_MEMBER"
  | "AUTH_NOT_FOUND"
  | "ROOM_NOT_FOUND"
  | "ROOM_CLOSED"
  | "STALE_VERSION"
  | "NOT_READY"
  | "INVALID_STAGE"
  | "IDEMPOTENCY_CONFLICT"
  | "NO_CANDIDATES"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR";

export class BotApiError extends Error {
  readonly status: number;
  readonly code: BotErrorCode;

  constructor(status: number, code: BotErrorCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function botJson(payload: unknown, status = 200): NextResponse {
  return NextResponse.json(payload, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

export function botErrorResponse(err: unknown): NextResponse {
  if (err instanceof BotApiError) {
    return botJson(
      { error: { code: err.code, message: err.message } },
      err.status
    );
  }
  if (err instanceof RoomServiceError) {
    return botJson(
      { error: { code: err.code, message: err.message } },
      err.status
    );
  }
  // 避免在错误日志中输出请求头、票据或令牌等敏感上下文
  console.error("[bot-api] internal error");
  return botJson(
    { error: { code: "INTERNAL_ERROR", message: "服务内部错误" } },
    500
  );
}

/** 递归按 key 排序序列化，确保等价 JSON 对象产生一致的请求摘要。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(",")}}`;
}

export function hashRequestBody(body: unknown): string {
  return crypto
    .createHash("sha256")
    .update(canonicalJson(body), "utf8")
    .digest("hex");
}

/**
 * 严格解析 JSON 请求体并按白名单校验字段。
 * 拒绝非对象、非法 JSON 或任何不在白名单中的字段。
 */
export async function parseStrictJsonObject(
  req: NextRequest,
  allowedKeys: readonly string[]
): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new BotApiError(400, "INVALID_REQUEST", "请求体必须为合法 JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BotApiError(400, "INVALID_REQUEST", "请求体必须为 JSON 对象");
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new BotApiError(
        400,
        "INVALID_REQUEST",
        `包含不允许的请求字段：${key}`
      );
    }
  }
  return obj;
}

const IDEMPOTENCY_KEY_RE = /^[0-9a-f]{64}$/i;

export function parseIdempotencyKey(req: NextRequest): string {
  const raw = req.headers.get("idempotency-key")?.trim() ?? "";
  if (!IDEMPOTENCY_KEY_RE.test(raw)) {
    throw new BotApiError(
      400,
      "INVALID_REQUEST",
      "缺少或格式错误的 Idempotency-Key"
    );
  }
  return raw.toLowerCase();
}

const ROOM_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;

export function parseBotRoomCode(raw: string): string {
  const trimmed = raw.trim();
  if (!ROOM_CODE_RE.test(trimmed)) {
    throw new BotApiError(400, "INVALID_REQUEST", "房间码格式无效");
  }
  return trimmed;
}

export function parseNonNegativeVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new BotApiError(
      400,
      "INVALID_REQUEST",
      "version 必须为非负安全整数"
    );
  }
  return value;
}

const IDEMPOTENCY_TTL_MS = 48 * 60 * 60 * 1000; // 48 小时（规范要求至少保留 24 小时）

export interface IdempotencyCheckParams {
  clientId: string;
  userScope: string;
  idempotencyKey: string;
  method: string;
  path: string;
  requestHash: string;
}

export interface IdempotencyHit {
  statusCode: number;
  responseBody: unknown;
}

export function checkIdempotencyInTx(
  db: DatabaseSync,
  params: IdempotencyCheckParams
): IdempotencyHit | null {
  const now = new Date().toISOString();
  db.prepare("DELETE FROM bot_idempotency_keys WHERE expires_at <= ?").run(now);

  const row = db
    .prepare(
      `SELECT method, path, request_hash, status_code, response_body
       FROM bot_idempotency_keys
       WHERE client_id = ? AND user_scope = ? AND idempotency_key = ?`
    )
    .get(params.clientId, params.userScope, params.idempotencyKey) as
    | {
        method: string;
        path: string;
        request_hash: string;
        status_code: number;
        response_body: string;
      }
    | undefined;

  if (!row) return null;

  if (
    row.method !== params.method ||
    row.path !== params.path ||
    row.request_hash !== params.requestHash
  ) {
    throw new BotApiError(
      409,
      "IDEMPOTENCY_CONFLICT",
      "Idempotency-Key 已被用于不同的请求内容"
    );
  }

  return {
    statusCode: Number(row.status_code),
    responseBody: JSON.parse(row.response_body),
  };
}

export function saveIdempotencyInTx(
  db: DatabaseSync,
  params: IdempotencyCheckParams & {
    statusCode: number;
    responseBody: unknown;
  }
): void {
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + IDEMPOTENCY_TTL_MS).toISOString();

  db.prepare(
    `INSERT INTO bot_idempotency_keys
      (client_id, user_scope, idempotency_key, method, path, request_hash, status_code, response_body, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.clientId,
    params.userScope,
    params.idempotencyKey,
    params.method,
    params.path,
    params.requestHash,
    params.statusCode,
    JSON.stringify(params.responseBody),
    createdAt,
    expiresAt
  );
}

// ---- 滑动窗口账号限流 ----

export type RateLimitBucket =
  | "auth"
  | "auth_poll"
  | "create_room"
  | "read_room"
  | "write_room"
  | "revoke";

const RATE_LIMIT_CONFIG: Record<
  RateLimitBucket,
  { limit: number; windowMs: number }
> = {
  auth: { limit: 60, windowMs: 60_000 },
  auth_poll: { limit: 40, windowMs: 60_000 },
  create_room: { limit: 20, windowMs: 60_000 },
  read_room: { limit: 120, windowMs: 60_000 },
  write_room: { limit: 120, windowMs: 60_000 },
  revoke: { limit: 30, windowMs: 60_000 },
};

const globalForRateLimit = globalThis as unknown as {
  __eatBotRateLimits?: Map<string, number[]>;
};

function getRateLimitMap(): Map<string, number[]> {
  if (!globalForRateLimit.__eatBotRateLimits) {
    globalForRateLimit.__eatBotRateLimits = new Map();
  }
  return globalForRateLimit.__eatBotRateLimits;
}

export function checkBotRateLimit(
  bucket: RateLimitBucket,
  subjectKey: string,
  overrideLimit?: number
): void {
  const cfg = RATE_LIMIT_CONFIG[bucket];
  const limit = overrideLimit ?? cfg.limit;
  const now = Date.now();
  const cutoff = now - cfg.windowMs;
  const map = getRateLimitMap();
  const compositeKey = `${bucket}:${subjectKey}`;

  const timestamps = (map.get(compositeKey) ?? []).filter((t) => t > cutoff);
  if (timestamps.length >= limit) {
    map.set(compositeKey, timestamps);
    throw new BotApiError(429, "RATE_LIMITED", "请求过于频繁，请稍后再试");
  }
  timestamps.push(now);
  map.set(compositeKey, timestamps);
}

export function resetBotRateLimits(): void {
  globalForRateLimit.__eatBotRateLimits?.clear();
}
