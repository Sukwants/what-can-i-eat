import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getDb, withImmediateTransaction } from "@/lib/db";
import { NoCandidatesError } from "@/lib/decision-engine/engine";
import { expireStaleRooms, getRoomDetail } from "@/lib/queries";
import { executeRoomDrawInTx } from "@/lib/room-draw";
import { emitRoomUpdate } from "@/lib/room-events";
import { insertRoomMemberWithDefaults } from "@/lib/user-defaults";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ code: string }> }
) {
  const { error } = await requireUser();
  if (error) return error;

  const { code } = await context.params;
  const room = getRoomDetail(code);
  if (!room) {
    return NextResponse.json({ error: "房间不存在" }, { status: 404 });
  }
  return NextResponse.json({ room });
}

/** Join room */
export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ code: string }> }
) {
  const { user, error } = await requireUser();
  if (error) return error;

  const { code } = await context.params;
  const normalized = code.trim().toUpperCase();
  const db = getDb();

  const outcome = withImmediateTransaction(db, () => {
    expireStaleRooms();
    const room = db
      .prepare("SELECT code, host_user_id, status FROM rooms WHERE code = ?")
      .get(normalized) as
      | { code: string; host_user_id: string; status: string }
      | undefined;

    if (!room) {
      return { status: 404 as const, error: "房间不存在" };
    }
    if (room.status === "closed") {
      return { status: 400 as const, error: "该房间已关闭" };
    }

    const now = new Date().toISOString();
    insertRoomMemberWithDefaults(db, normalized, user.id, now, false);
    db.prepare(
      "UPDATE rooms SET version = version + 1, updated_at = ? WHERE code = ?"
    ).run(now, normalized);

    return { status: 200 as const, room: getRoomDetail(normalized) };
  });

  if (outcome.status !== 200) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.status });
  }

  emitRoomUpdate(normalized);
  return NextResponse.json({ room: outcome.room });
}

/** Update current member's round exclusions & ready state */
export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ code: string }> }
) {
  const { user, error } = await requireUser();
  if (error) return error;

  const { code } = await context.params;
  const normalized = code.trim().toUpperCase();
  let body: {
    excludedZoneIds?: string[];
    excludedRestaurantIds?: string[];
    excludedTags?: string[];
    likes?: string[];
    dislikes?: string[];
    noExplore?: boolean;
    groupIds?: string[];
    ready?: boolean;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
  }

  const db = getDb();

  const outcome = withImmediateTransaction(db, () => {
    expireStaleRooms();
    const room = db
      .prepare("SELECT code, host_user_id, status FROM rooms WHERE code = ?")
      .get(normalized) as
      | { code: string; host_user_id: string; status: string }
      | undefined;
    if (!room) {
      return { status: 404 as const, error: "房间不存在" };
    }
    if (room.status === "closed") {
      return { status: 400 as const, error: "房间已关闭" };
    }

    const now = new Date().toISOString();
    const member = db
      .prepare(
        `SELECT excluded_zone_ids, excluded_restaurant_ids, excluded_tags,
                likes, dislikes, no_explore, ready
         FROM room_members WHERE room_code = ? AND user_id = ?`
      )
      .get(normalized, user.id) as
      | {
          excluded_zone_ids: string;
          excluded_restaurant_ids: string;
          excluded_tags: string;
          likes: string;
          dislikes: string;
          no_explore: number;
          ready: number;
        }
      | undefined;

    const isHost = room.host_user_id === user.id;

    // 非房主点击「取消就绪」时，视为退出房间成员列表（未就绪不占坑）
    if (body.ready === false && !isHost) {
      db.prepare(
        "DELETE FROM room_members WHERE room_code = ? AND user_id = ?"
      ).run(normalized, user.id);
      db.prepare(
        "UPDATE rooms SET version = version + 1, updated_at = ? WHERE code = ?"
      ).run(now, normalized);
      return { status: 200 as const, room: getRoomDetail(normalized) };
    }

    // Ensure user is a member when joining/readying or host updating
    const base =
      member ?? insertRoomMemberWithDefaults(db, normalized, user.id, now, false);

    const nextZones = Array.isArray(body.excludedZoneIds)
      ? JSON.stringify(body.excludedZoneIds)
      : base.excluded_zone_ids;
    const nextRests = Array.isArray(body.excludedRestaurantIds)
      ? JSON.stringify(body.excludedRestaurantIds)
      : base.excluded_restaurant_ids;
    const nextTags = Array.isArray(body.excludedTags)
      ? JSON.stringify(body.excludedTags)
      : base.excluded_tags;
    const nextLikes = Array.isArray(body.likes)
      ? JSON.stringify(body.likes)
      : base.likes;
    const nextDislikes = Array.isArray(body.dislikes)
      ? JSON.stringify(body.dislikes)
      : base.dislikes;
    const nextNoExplore =
      typeof body.noExplore === "boolean"
        ? body.noExplore
          ? 1
          : 0
        : base.no_explore;
    const nextReady =
      typeof body.ready === "boolean" ? (body.ready ? 1 : 0) : base.ready;

    db.prepare(
      `UPDATE room_members
       SET excluded_zone_ids = ?, excluded_restaurant_ids = ?, excluded_tags = ?,
           likes = ?, dislikes = ?, no_explore = ?, ready = ?
       WHERE room_code = ? AND user_id = ?`
    ).run(
      nextZones,
      nextRests,
      nextTags,
      nextLikes,
      nextDislikes,
      nextNoExplore,
      nextReady,
      normalized,
      user.id
    );

    if (
      Array.isArray(body.groupIds) &&
      (room.host_user_id === user.id || user.role === "admin")
    ) {
      db.prepare(
        "UPDATE rooms SET group_ids = ?, version = version + 1, updated_at = ? WHERE code = ?"
      ).run(JSON.stringify(body.groupIds), now, normalized);
    } else {
      db.prepare(
        "UPDATE rooms SET version = version + 1, updated_at = ? WHERE code = ?"
      ).run(now, normalized);
    }

    let updated = getRoomDetail(normalized);
    // 人数 > 1 且全部就绪，且尚未进入抽选/开奖结果时，自动启动第一阶段随机
    if (
      updated &&
      updated.status === "open" &&
      !updated.resultRestaurant &&
      !updated.drawState.lockedGroupId &&
      updated.members.length > 1 &&
      updated.members.every((m) => m.ready)
    ) {
      try {
        updated = executeRoomDrawInTx(updated, "group", false, updated.version);
      } catch (err) {
        if (!(err instanceof NoCandidatesError)) throw err;
      }
    }

    return { status: 200 as const, room: updated };
  });

  if (outcome.status !== 200) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.status });
  }

  emitRoomUpdate(normalized);
  return NextResponse.json({ room: outcome.room });
}

/** Close room (host or admin) */
export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ code: string }> }
) {
  const { user, error } = await requireUser();
  if (error) return error;

  const { code } = await context.params;
  const normalized = code.trim().toUpperCase();
  const db = getDb();

  const outcome = withImmediateTransaction(db, () => {
    const room = db
      .prepare("SELECT code, host_user_id FROM rooms WHERE code = ?")
      .get(normalized) as { code: string; host_user_id: string } | undefined;

    if (!room) {
      return { status: 404 as const, error: "房间不存在" };
    }
    if (room.host_user_id !== user.id && user.role !== "admin") {
      return { status: 403 as const, error: "仅房主或管理员可关闭房间" };
    }

    db.prepare(
      "UPDATE rooms SET status = 'closed', version = version + 1, updated_at = ? WHERE code = ?"
    ).run(new Date().toISOString(), normalized);
    return { status: 200 as const };
  });

  if (outcome.status !== 200) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.status });
  }

  emitRoomUpdate(normalized);
  return NextResponse.json({ ok: true });
}
