import { getDb, withImmediateTransaction } from "./db";
import { draw, drawGroup } from "./decision-engine/engine";
import { KFC_UNIT_ID } from "./groups";
import {
  getRoomDetail,
  listRestaurants,
  loadParticipantsMeals,
  restaurantsToEngineUnits,
} from "./queries";
import { emitRoomUpdate } from "./room-events";
import type { RoomDetail, RoomDrawState } from "./types";

export class RoomVersionConflictError extends Error {
  constructor() {
    super("STALE_VERSION");
  }
}

/**
 * 在已有事务内执行一次房间抽取（Stage 1 抽大区，或 Stage 2 抽具体饭店）并递增房间版本号。
 * 调用方负责在事务提交后触发 emitRoomUpdate(room.code)。
 */
export function executeRoomDrawInTx(
  room: RoomDetail,
  stage: "group" | "place",
  isRedraw = false,
  expectedVersion?: number
): RoomDetail | null {
  const all = listRestaurants();
  const mealsMap = loadParticipantsMeals(room.members.map((m) => m.userId));

  const participants = room.members.map((m) => {
    const dislikes = new Set([
      ...m.dislikes,
      ...m.personalBlacklistIds,
      ...m.excludedTags,
      ...m.excludedRestaurantIds,
    ]);
    for (const r of all) {
      if (m.excludedZoneIds.includes(r.zoneId)) {
        dislikes.add(r.id);
      }
    }
    return {
      userId: m.userId,
      likes: m.likes,
      dislikes: Array.from(dislikes),
      noExplore: m.noExplore,
      meals: mealsMap.get(m.userId) ?? {},
    };
  });

  const prevDrawn = isRedraw ? room.drawState.drawnIds : [];
  const lockedGroupId =
    stage === "place" ? room.drawState.lockedGroupId : null;

  const engineInput = {
    units: restaurantsToEngineUnits(all),
    participants,
    groupIds: room.groupIds,
    drawnIds: prevDrawn,
    lockedGroupId,
    now: new Date(),
    kfcUnitId: KFC_UNIT_ID,
  };

  const db = getDb();
  const now = new Date().toISOString();
  const targetVersion = expectedVersion ?? room.version;

  if (stage === "group") {
    const gOut = drawGroup(engineInput);
    if (gOut.egg) {
      const nextDrawState: RoomDrawState = {
        drawnIds: [gOut.egg.unitId],
        lockedGroupId: null,
        exhausted: false,
        egg: gOut.egg.egg,
        relaxLevel: 0,
        relaxNotes: [],
        likeCount: 0,
      };
      const res = db
        .prepare(
          `UPDATE rooms
           SET status = 'drawn',
               result_restaurant_id = ?,
               result_reason = ?,
               draw_state = ?,
               draw_count = draw_count + 1,
               version = version + 1,
               updated_at = ?
           WHERE code = ? AND version = ?`
        )
        .run(
          gOut.egg.unitId,
          gOut.egg.reason,
          JSON.stringify(nextDrawState),
          now,
          room.code,
          targetVersion
        );
      if (res.changes !== 1) throw new RoomVersionConflictError();
    } else {
      const nextDrawState: RoomDrawState = {
        drawnIds: [],
        lockedGroupId: gOut.groupId,
        groupCandidateCount: gOut.candidateCount,
        exhausted: false,
        egg: null,
        relaxLevel: gOut.relaxLevel,
        relaxNotes: gOut.relaxNotes,
        likeCount: 0,
      };
      const res = db
        .prepare(
          `UPDATE rooms
           SET status = 'open',
               result_restaurant_id = NULL,
               result_reason = NULL,
               draw_state = ?,
               version = version + 1,
               updated_at = ?
           WHERE code = ? AND version = ?`
        )
        .run(JSON.stringify(nextDrawState), now, room.code, targetVersion);
      if (res.changes !== 1) throw new RoomVersionConflictError();
      // Redrawing the same group may leave draw_state byte-for-byte identical.
      db.prepare(
        "UPDATE bot_events SET type = 'room.group_drawn' WHERE room_id = ? AND version = ? AND type = 'room.updated'"
      ).run(room.code + ":" + room.createdAt, targetVersion + 1);
    }
    return getRoomDetail(room.code);
  }

  const out = draw(engineInput);
  const nextDrawState: RoomDrawState = {
    drawnIds: out.exhausted
      ? [out.unitId]
      : Array.from(new Set([...prevDrawn, out.unitId])),
    lockedGroupId: out.groupId ?? lockedGroupId,
    exhausted: out.exhausted,
    egg: out.egg,
    relaxLevel: out.relaxLevel,
    relaxNotes: out.relaxNotes,
    likeCount: out.likeCount,
  };

  const res = db
    .prepare(
      `UPDATE rooms
       SET status = 'drawn',
           result_restaurant_id = ?,
           result_reason = ?,
           draw_state = ?,
           draw_count = draw_count + 1,
           version = version + 1,
           updated_at = ?
       WHERE code = ? AND version = ?`
    )
    .run(
      out.unitId,
      out.reason,
      JSON.stringify(nextDrawState),
      now,
      room.code,
      targetVersion
    );
  if (res.changes !== 1) throw new RoomVersionConflictError();

  return getRoomDetail(room.code);
}

/**
 * 执行一次房间抽取（Stage 1 抽大区，或 Stage 2 抽具体饭店）并持久化 + 广播。
 */
export function executeRoomDraw(
  room: RoomDetail,
  stage: "group" | "place",
  isRedraw = false
): RoomDetail | null {
  const db = getDb();
  const updated = withImmediateTransaction(db, () =>
    executeRoomDrawInTx(room, stage, isRedraw, room.version)
  );
  emitRoomUpdate(room.code);
  return updated;
}
