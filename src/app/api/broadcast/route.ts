import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { generateRoomCode, getDb } from "@/lib/db";
import {
  expireStaleRooms,
  getDefaultGroupIds,
  getRoomDetail,
  listActiveBroadcasts,
} from "@/lib/queries";
import { emitBroadcast } from "@/lib/room-events";
import type { MealBroadcast } from "@/lib/types";
import { insertRoomMemberWithDefaults } from "@/lib/user-defaults";

const globalForRate = globalThis as unknown as {
  __broadcastBan?: Map<string, number>;
};

function getBanMap(): Map<string, number> {
  if (!globalForRate.__broadcastBan) {
    globalForRate.__broadcastBan = new Map();
  }
  return globalForRate.__broadcastBan;
}

export async function GET() {
  const { error } = await requireUser();
  if (error) return error;

  return NextResponse.json({ broadcasts: listActiveBroadcasts() });
}

export async function POST(req: NextRequest) {
  const { user, error } = await requireUser();
  if (error) return error;

  const banMap = getBanMap();
  const nowMs = Date.now();
  const banUntil = banMap.get(user.id) ?? 0;
  if (nowMs < banUntil) {
    const retryAfterSec = Math.max(1, Math.ceil((banUntil - nowMs) / 1000));
    return NextResponse.json(
      {
        error: `连点已达上限，服务拒绝中（${retryAfterSec}s 后恢复）`,
        retryAfterSec,
      },
      { status: 429 }
    );
  }

  let body: {
    message?: string;
    forceNew?: boolean;
    roomCode?: string;
    combo?: number;
  };
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const combo =
    typeof body.combo === "number" && Number.isFinite(body.combo)
      ? Math.max(1, Math.min(9999, Math.round(body.combo)))
      : 1;
  if (combo >= 500) {
    banMap.set(user.id, nowMs + 10_000);
    return NextResponse.json(
      {
        error: "连点达到 500 次，已关闭连点并拒绝服务 10s",
        retryAfterSec: 10,
      },
      { status: 429 }
    );
  }
  const rawMessage = (body.message ?? "").trim().slice(0, 40) || "吃什么？";
  const message =
    combo > 100 ? "正在疯狂连点试图 DoS 攻击，你们到底吃不吃？" : rawMessage;
  expireStaleRooms();
  const db = getDb();

  const requestedCode = body.roomCode?.trim().toUpperCase();
  if (requestedCode) {
    const targetRoom = db
      .prepare("SELECT code, status FROM rooms WHERE code = ?")
      .get(requestedCode) as { code: string; status: string } | undefined;
    if (!targetRoom || targetRoom.status === "closed") {
      return NextResponse.json({ error: "房间不存在或已关闭" }, { status: 400 });
    }
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    db.prepare("UPDATE rooms SET updated_at = ? WHERE code = ?").run(
      now,
      requestedCode
    );
    db.prepare(
      `INSERT INTO broadcasts (id, room_code, user_id, username, user_region, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, requestedCode, user.id, user.username, user.region, message, now);

    const broadcast: MealBroadcast = {
      id,
      roomCode: requestedCode,
      userId: user.id,
      username: user.username,
      userRegion: user.region,
      message,
      combo,
      createdAt: now,
    };
    emitBroadcast(broadcast);
    return NextResponse.json(
      { broadcast, room: getRoomDetail(requestedCode) },
      { status: 201 }
    );
  }

  const existingOpen = body.forceNew
    ? undefined
    : (db
        .prepare(
          `SELECT code FROM rooms
           WHERE host_user_id = ? AND status = 'open'
           ORDER BY updated_at DESC LIMIT 1`
        )
        .get(user.id) as { code: string } | undefined);

  let code = existingOpen?.code ?? generateRoomCode();
  if (!existingOpen) {
    for (let i = 0; i < 10; i++) {
      const exists = db
        .prepare("SELECT code FROM rooms WHERE code = ?")
        .get(code);
      if (!exists) break;
      code = generateRoomCode();
    }
  }

  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const groupIdsJson = JSON.stringify(getDefaultGroupIds());

  db.exec("BEGIN");
  try {
    if (existingOpen) {
      db.prepare("UPDATE rooms SET updated_at = ? WHERE code = ?").run(
        now,
        code
      );
    } else {
      db.prepare(
        `INSERT INTO rooms (code, host_user_id, status, draw_count, group_ids, draw_state, created_at, updated_at)
         VALUES (?, ?, 'open', 0, ?, '{}', ?, ?)`
      ).run(code, user.id, groupIdsJson, now, now);

      insertRoomMemberWithDefaults(db, code, user.id, now, false);
    }

    db.prepare(
      `INSERT INTO broadcasts (id, room_code, user_id, username, user_region, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, code, user.id, user.username, user.region, message, now);

    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  const broadcast: MealBroadcast = {
    id,
    roomCode: code,
    userId: user.id,
    username: user.username,
    userRegion: user.region,
    message,
    combo,
    createdAt: now,
  };

  emitBroadcast(broadcast);

  return NextResponse.json(
    { broadcast, room: getRoomDetail(code) },
    { status: 201 }
  );
}
