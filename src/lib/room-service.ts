import type { DatabaseSync } from "node:sqlite";
import { generateRoomCode, getDb } from "./db";
import { NoCandidatesError } from "./decision-engine/engine";
import {
  getDefaultGroupIds,
  getRoomDetail,
  listZones,
} from "./queries";
import {
  executeRoomDrawInTx,
  RoomVersionConflictError,
} from "./room-draw";
import type { RoomDetail, UserPublic } from "./types";
import { insertRoomMemberWithDefaults } from "./user-defaults";

export type RoomErrorCode =
  | "INVALID_REQUEST"
  | "INVALID_GROUPS"
  | "FORBIDDEN"
  | "NOT_MEMBER"
  | "ROOM_NOT_FOUND"
  | "ROOM_CLOSED"
  | "STALE_VERSION"
  | "NOT_READY"
  | "INVALID_STAGE"
  | "NO_CANDIDATES";

export class RoomServiceError extends Error {
  readonly status: number;
  readonly code: RoomErrorCode;

  constructor(status: number, code: RoomErrorCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function canManageRoom(room: RoomDetail, user: UserPublic): boolean {
  return room.hostUserId === user.id || user.role === "admin";
}

function shouldAutoDraw(room: RoomDetail): boolean {
  return (
    room.status === "open" &&
    !room.resultRestaurant &&
    !room.drawState.lockedGroupId &&
    room.members.length > 1 &&
    room.members.every((m) => m.ready)
  );
}

function maybeAutoDrawInTx(room: RoomDetail): {
  room: RoomDetail;
  autoDrawNoCandidates: boolean;
} {
  if (!shouldAutoDraw(room)) {
    return { room, autoDrawNoCandidates: false };
  }
  try {
    const drawn = executeRoomDrawInTx(room, "group", false, room.version);
    return { room: drawn ?? room, autoDrawNoCandidates: false };
  } catch (err) {
    if (err instanceof NoCandidatesError) {
      return { room, autoDrawNoCandidates: true };
    }
    if (err instanceof RoomVersionConflictError) {
      throw new RoomServiceError(409, "STALE_VERSION", "房间已更新，请刷新后重试");
    }
    throw err;
  }
}

/** 在当前事务内创建一个普通房间，房主自动加入并复制其个人缺省条件（未就绪）。 */
export function createRoomInTx(
  user: UserPublic,
  db: DatabaseSync = getDb()
): RoomDetail {
  let code = generateRoomCode();
  for (let i = 0; i < 20; i++) {
    const exists = db
      .prepare("SELECT code FROM rooms WHERE code = ?")
      .get(code);
    if (!exists) break;
    code = generateRoomCode();
  }

  const now = new Date().toISOString();
  const groupIdsJson = JSON.stringify(getDefaultGroupIds());

  db.prepare(
    `INSERT INTO rooms (code, host_user_id, status, draw_count, group_ids, draw_state, version, created_at, updated_at)
     VALUES (?, ?, 'open', 0, ?, '{}', 1, ?, ?)`
  ).run(code, user.id, groupIdsJson, now, now);

  insertRoomMemberWithDefaults(db, code, user.id, now, false);

  const detail = getRoomDetail(code);
  if (!detail) {
    throw new Error("Failed to load newly created room");
  }
  return detail;
}

/** 验证并规范化大区 ID 列表（非空、无重复、全部为有效大区 ID）。 */
export function validateGroupIds(groupIds: unknown): string[] {
  if (!Array.isArray(groupIds) || groupIds.length === 0) {
    throw new RoomServiceError(400, "INVALID_GROUPS", "参与大区不能为空");
  }
  const seen = new Set<string>();
  const validIds = new Set(listZones().map((z) => z.id));
  const out: string[] = [];
  for (const item of groupIds) {
    if (typeof item !== "string" || !item.trim()) {
      throw new RoomServiceError(400, "INVALID_GROUPS", "参与大区 ID 格式无效");
    }
    if (seen.has(item)) {
      throw new RoomServiceError(400, "INVALID_GROUPS", "参与大区不能重复");
    }
    if (!validIds.has(item)) {
      throw new RoomServiceError(
        400,
        "INVALID_GROUPS",
        `包含无效的大区 ID：${item}`
      );
    }
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * 在事务内加入房间并更新就绪状态。
 * 首次加入复制个人缺省值；重复加入按成员处理，不重置条件。
 */
export function joinRoomInTx(
  params: {
    code: string;
    user: UserPublic;
    ready: boolean;
    expectedVersion: number;
  },
  db: DatabaseSync = getDb()
): { room: RoomDetail; autoDrawNoCandidates: boolean } {
  const code = normalizeRoomCode(params.code);
  const room = getRoomDetail(code);
  if (!room) {
    throw new RoomServiceError(404, "ROOM_NOT_FOUND", "房间不存在");
  }
  if (room.status === "closed") {
    throw new RoomServiceError(409, "ROOM_CLOSED", "房间已关闭");
  }
  if (room.version !== params.expectedVersion) {
    throw new RoomServiceError(409, "STALE_VERSION", "房间已更新，请刷新后重试");
  }
  if (room.status === "drawn" || room.resultRestaurant !== null) {
    throw new RoomServiceError(
      409,
      "INVALID_STAGE",
      "房间已开奖，无法加入或修改就绪状态"
    );
  }

  const now = new Date().toISOString();
  const existing = room.members.find((m) => m.userId === params.user.id);
  if (!existing) {
    insertRoomMemberWithDefaults(db, code, params.user.id, now, params.ready);
  } else {
    db.prepare(
      "UPDATE room_members SET ready = ? WHERE room_code = ? AND user_id = ?"
    ).run(params.ready ? 1 : 0, code, params.user.id);
  }

  const res = db
    .prepare(
      "UPDATE rooms SET version = version + 1, updated_at = ? WHERE code = ? AND version = ?"
    )
    .run(now, code, params.expectedVersion);
  if (res.changes !== 1) {
    throw new RoomServiceError(409, "STALE_VERSION", "房间已更新，请刷新后重试");
  }

  const updated = getRoomDetail(code);
  if (!updated) {
    throw new RoomServiceError(404, "ROOM_NOT_FOUND", "房间不存在");
  }
  return maybeAutoDrawInTx(updated);
}

/**
 * 在事务内更新当前成员的就绪状态。
 * ready=true 为就绪；ready=false 时房主保留席位并取消就绪，普通成员退出。
 */
export function updateMemberReadyInTx(
  params: {
    code: string;
    user: UserPublic;
    ready: boolean;
    expectedVersion: number;
  },
  db: DatabaseSync = getDb()
): { room: RoomDetail; autoDrawNoCandidates: boolean } {
  const code = normalizeRoomCode(params.code);
  const room = getRoomDetail(code);
  if (!room) {
    throw new RoomServiceError(404, "ROOM_NOT_FOUND", "房间不存在");
  }
  if (room.status === "closed") {
    throw new RoomServiceError(409, "ROOM_CLOSED", "房间已关闭");
  }

  const existing = room.members.find((m) => m.userId === params.user.id);
  if (!existing) {
    throw new RoomServiceError(403, "NOT_MEMBER", "你尚未加入该房间");
  }
  if (room.version !== params.expectedVersion) {
    throw new RoomServiceError(409, "STALE_VERSION", "房间已更新，请刷新后重试");
  }
  if (room.status === "drawn" || room.resultRestaurant !== null) {
    throw new RoomServiceError(
      409,
      "INVALID_STAGE",
      "房间已开奖，无法切换就绪状态"
    );
  }

  const now = new Date().toISOString();
  const isHost = room.hostUserId === params.user.id;
  if (!params.ready && !isHost) {
    db.prepare(
      "DELETE FROM room_members WHERE room_code = ? AND user_id = ?"
    ).run(code, params.user.id);
  } else {
    db.prepare(
      "UPDATE room_members SET ready = ? WHERE room_code = ? AND user_id = ?"
    ).run(params.ready ? 1 : 0, code, params.user.id);
  }

  const res = db
    .prepare(
      "UPDATE rooms SET version = version + 1, updated_at = ? WHERE code = ? AND version = ?"
    )
    .run(now, code, params.expectedVersion);
  if (res.changes !== 1) {
    throw new RoomServiceError(409, "STALE_VERSION", "房间已更新，请刷新后重试");
  }

  const updated = getRoomDetail(code);
  if (!updated) {
    throw new RoomServiceError(404, "ROOM_NOT_FOUND", "房间不存在");
  }
  return maybeAutoDrawInTx(updated);
}

/**
 * 在事务内替换参与大区（仅房主或管理员，且本轮未锁区、未出结果）。
 */
export function replaceRoomGroupsInTx(
  params: {
    code: string;
    user: UserPublic;
    groupIds: string[];
    expectedVersion: number;
  },
  db: DatabaseSync = getDb()
): { room: RoomDetail; autoDrawNoCandidates: boolean } {
  const validGroupIds = validateGroupIds(params.groupIds);
  const code = normalizeRoomCode(params.code);
  const room = getRoomDetail(code);
  if (!room) {
    throw new RoomServiceError(404, "ROOM_NOT_FOUND", "房间不存在");
  }
  if (room.status === "closed") {
    throw new RoomServiceError(409, "ROOM_CLOSED", "房间已关闭");
  }
  if (!canManageRoom(room, params.user)) {
    throw new RoomServiceError(
      403,
      "FORBIDDEN",
      "仅房主或管理员可修改参与大区"
    );
  }
  if (room.version !== params.expectedVersion) {
    throw new RoomServiceError(409, "STALE_VERSION", "房间已更新，请刷新后重试");
  }
  if (
    room.status !== "open" ||
    room.resultRestaurant !== null ||
    room.drawState.lockedGroupId !== null
  ) {
    throw new RoomServiceError(
      409,
      "INVALID_STAGE",
      "当前阶段无法修改参与大区"
    );
  }

  const now = new Date().toISOString();
  const res = db
    .prepare(
      "UPDATE rooms SET group_ids = ?, version = version + 1, updated_at = ? WHERE code = ? AND version = ?"
    )
    .run(JSON.stringify(validGroupIds), now, code, params.expectedVersion);
  if (res.changes !== 1) {
    throw new RoomServiceError(409, "STALE_VERSION", "房间已更新，请刷新后重试");
  }

  const updated = getRoomDetail(code);
  if (!updated) {
    throw new RoomServiceError(404, "ROOM_NOT_FOUND", "房间不存在");
  }
  return maybeAutoDrawInTx(updated);
}

/**
 * 在事务内推进房间抽取（仅房主或管理员）。
 */
export function drawRoomInTx(params: {
  code: string;
  user: UserPublic;
  stage: "group" | "place";
  redraw: boolean;
  expectedVersion: number;
}): RoomDetail {
  const code = normalizeRoomCode(params.code);
  const room = getRoomDetail(code);
  if (!room) {
    throw new RoomServiceError(404, "ROOM_NOT_FOUND", "房间不存在");
  }
  if (room.status === "closed") {
    throw new RoomServiceError(409, "ROOM_CLOSED", "房间已关闭");
  }
  if (!canManageRoom(room, params.user)) {
    throw new RoomServiceError(403, "FORBIDDEN", "仅房主或管理员可推进抽取");
  }
  if (room.version !== params.expectedVersion) {
    throw new RoomServiceError(409, "STALE_VERSION", "房间已更新，请刷新后重试");
  }

  if (params.stage === "group") {
    if (params.redraw) {
      throw new RoomServiceError(
        400,
        "INVALID_REQUEST",
        "抽大区或重抽大区时 redraw 必须为 false"
      );
    }
    const isInitialDraw =
      room.status === "open" &&
      room.drawState.lockedGroupId === null &&
      room.resultRestaurant === null;
    if (
      isInitialDraw &&
      room.members.length > 1 &&
      !room.members.every((m) => m.ready)
    ) {
      throw new RoomServiceError(
        409,
        "NOT_READY",
        "多人房间初次抽取前需要全员就绪"
      );
    }
  } else {
    // stage === "place"
    if (!params.redraw) {
      if (
        room.status !== "open" ||
        room.drawState.lockedGroupId === null ||
        room.resultRestaurant !== null
      ) {
        throw new RoomServiceError(
          409,
          "INVALID_STAGE",
          "请先锁定大区后再抽具体饭店"
        );
      }
    } else {
      if (room.status !== "drawn" || room.resultRestaurant === null) {
        throw new RoomServiceError(
          409,
          "INVALID_STAGE",
          "当前尚未开奖，无法换一家"
        );
      }
    }
  }

  try {
    const updated = executeRoomDrawInTx(
      room,
      params.stage,
      params.redraw,
      params.expectedVersion
    );
    if (!updated) {
      throw new RoomServiceError(404, "ROOM_NOT_FOUND", "房间不存在");
    }
    return updated;
  } catch (err) {
    if (err instanceof NoCandidatesError) {
      throw new RoomServiceError(
        422,
        "NO_CANDIDATES",
        "所选大区域内没有可用餐厅，请调整大区域或条件后再试"
      );
    }
    if (err instanceof RoomVersionConflictError) {
      throw new RoomServiceError(
        409,
        "STALE_VERSION",
        "房间已更新，请刷新后重试"
      );
    }
    throw err;
  }
}
