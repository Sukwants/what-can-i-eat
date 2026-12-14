import { initBotBroadcast } from "./bot-broadcast";
import { initBotEvents } from "./bot-events";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { addColumnIfMissing, ensureDataPack } from "./datapack";

const globalForDb = globalThis as unknown as {
  __eatDb?: DatabaseSync;
};

function getDbPath(): string {
  const custom = process.env.EAT_DB_PATH;
  if (custom) return path.resolve(custom);
  return path.join(process.cwd(), "data", "eat.db");
}

function initSchema(db: DatabaseSync) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      token TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'user')),
      region TEXT NOT NULL DEFAULT '未设置',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zones (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      zone_id TEXT NOT NULL REFERENCES zones(id) ON DELETE RESTRICT,
      name TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      note TEXT NOT NULL DEFAULT '',
      head_revision_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restaurant_revisions (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      parent_id TEXT,
      reverted_from_id TEXT,
      zone_id TEXT NOT NULL,
      name TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      note TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL,
      author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      author_username TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS preferences (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK(type IN ('favorite', 'blacklist')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, restaurant_id, type)
    );

    CREATE TABLE IF NOT EXISTS checkins (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      room_code TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rooms (
      code TEXT PRIMARY KEY,
      host_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('open', 'drawn', 'closed')) DEFAULT 'open',
      result_restaurant_id TEXT REFERENCES restaurants(id) ON DELETE SET NULL,
      result_reason TEXT,
      draw_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS room_members (
      room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      excluded_zone_ids TEXT NOT NULL DEFAULT '[]',
      excluded_restaurant_ids TEXT NOT NULL DEFAULT '[]',
      excluded_tags TEXT NOT NULL DEFAULT '[]',
      ready INTEGER NOT NULL DEFAULT 0,
      joined_at TEXT NOT NULL,
      PRIMARY KEY (room_code, user_id)
    );

    CREATE TABLE IF NOT EXISTS broadcasts (
      id TEXT PRIMARY KEY,
      room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      username TEXT NOT NULL,
      user_region TEXT NOT NULL,
      message TEXT NOT NULL DEFAULT '吃什么？',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS windows (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      floor_id TEXT,
      floor_label TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      note TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS user_round_defaults (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      likes TEXT NOT NULL DEFAULT '[]',
      dislikes TEXT NOT NULL DEFAULT '[]',
      no_explore INTEGER NOT NULL DEFAULT 0,
      excluded_zone_ids TEXT NOT NULL DEFAULT '[]',
      excluded_restaurant_ids TEXT NOT NULL DEFAULT '[]',
      excluded_tags TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bot_auth_requests (
      id TEXT PRIMARY KEY,
      ticket_hash TEXT UNIQUE NOT NULL,
      state TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected', 'consumed')) DEFAULT 'pending',
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      delivered_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bot_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT UNIQUE NOT NULL,
      label TEXT NOT NULL DEFAULT 'QQ 机器人',
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );

    CREATE TABLE IF NOT EXISTS bot_idempotency_keys (
      client_id TEXT NOT NULL,
      user_scope TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      method TEXT NOT NULL,
      path TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      response_body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      PRIMARY KEY (client_id, user_scope, idempotency_key)
    );

    CREATE INDEX IF NOT EXISTS idx_windows_restaurant ON windows(restaurant_id);
    CREATE INDEX IF NOT EXISTS idx_restaurants_zone ON restaurants(zone_id);
    CREATE INDEX IF NOT EXISTS idx_revisions_restaurant ON restaurant_revisions(restaurant_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_checkins_restaurant ON checkins(restaurant_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_checkins_user ON checkins(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_comments_restaurant ON comments(restaurant_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_broadcasts_created ON broadcasts(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bot_auth_requests_expires ON bot_auth_requests(expires_at);
    CREATE INDEX IF NOT EXISTS idx_bot_tokens_user ON bot_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_bot_idempotency_expires ON bot_idempotency_keys(expires_at);
  `);

  // ---- 增量迁移（幂等） ----
  addColumnIfMissing(db, "zones", "default_selected", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "restaurants", "kind", "TEXT NOT NULL DEFAULT 'restaurant'");
  addColumnIfMissing(db, "restaurants", "area", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(db, "checkins", "window_id", "TEXT");
  addColumnIfMissing(db, "checkins", "rating", "INTEGER");
  addColumnIfMissing(db, "checkins", "meal_date", "TEXT");
  addColumnIfMissing(db, "room_members", "likes", "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing(db, "room_members", "dislikes", "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing(db, "room_members", "no_explore", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "rooms", "group_ids", "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing(db, "rooms", "draw_state", "TEXT NOT NULL DEFAULT '{}'");
  addColumnIfMissing(db, "rooms", "version", "INTEGER NOT NULL DEFAULT 1");

  // 若旧库已按回调版建表（CHECK 约束不含 'consumed'），幂等迁移到轮询版表结构
  const botAuthTable = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bot_auth_requests'"
    )
    .get() as { sql: string } | undefined;
  if (botAuthTable && !botAuthTable.sql.includes("'consumed'")) {
    db.exec(`
      BEGIN;
      CREATE TABLE bot_auth_requests_new (
        id TEXT PRIMARY KEY,
        ticket_hash TEXT UNIQUE NOT NULL,
        state TEXT UNIQUE NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected', 'consumed')) DEFAULT 'pending',
        user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        delivered_at TEXT,
        created_at TEXT NOT NULL
      );
      INSERT INTO bot_auth_requests_new
        (id, ticket_hash, state, status, user_id, expires_at, consumed_at, delivered_at, created_at)
      SELECT
        id,
        ticket_hash,
        state,
        CASE
          WHEN status = 'approved' THEN 'consumed'
          WHEN status = 'failed' THEN 'rejected'
          ELSE status
        END,
        user_id,
        expires_at,
        consumed_at,
        CASE WHEN status = 'approved' THEN consumed_at ELSE NULL END,
        created_at
      FROM bot_auth_requests;
      DROP TABLE bot_auth_requests;
      ALTER TABLE bot_auth_requests_new RENAME TO bot_auth_requests;
      CREATE INDEX IF NOT EXISTS idx_bot_auth_requests_expires ON bot_auth_requests(expires_at);
      COMMIT;
    `);
  } else {
    addColumnIfMissing(db, "bot_auth_requests", "delivered_at", "TEXT");
  }
  db.exec(
    "UPDATE checkins SET meal_date = date(created_at, '+8 hours') WHERE meal_date IS NULL"
  );
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_checkins_meal ON checkins(user_id, restaurant_id, meal_date)"
  );
}

function seedIfEmpty(db: DatabaseSync) {
  const row = db.prepare("SELECT COUNT(*) as count FROM users").get() as {
    count: number;
  };
  if (row.count > 0) return;

  const now = new Date().toISOString();
  const adminId = crypto.randomUUID();
  const adminToken = process.env.EAT_ADMIN_TOKEN || "admin-eat-2026";

  db.prepare(
    `INSERT INTO users (id, username, token, role, region, created_at)
     VALUES (?, ?, ?, 'admin', ?, ?)`
  ).run(adminId, "admin", adminToken, "未设置", now);
}

export function getDb(): DatabaseSync {
  if (!globalForDb.__eatDb) {
    const dbPath = getDbPath();
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    initSchema(db);
    initBotEvents(db);
    initBotBroadcast(db);
    seedIfEmpty(db);
    ensureDataPack(db);
    globalForDb.__eatDb = db;
  }
  return globalForDb.__eatDb;
}

export function generateToken(length = 18): string {
  return crypto.randomBytes(length).toString("base64url").slice(0, length);
}

export function generateRevisionId(): string {
  return crypto.randomBytes(6).toString("hex");
}

export function generateRoomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) {
    code += chars[crypto.randomInt(0, chars.length)];
  }
  return code;
}

export function withImmediateTransaction<T>(
  db: DatabaseSync,
  fn: () => T
): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback error when already rolled back
    }
    throw err;
  }
}

export function safeParseStringArray(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim())
        .filter(Boolean);
    }
  } catch {
    // ignore malformed json
  }
  return [];
}
