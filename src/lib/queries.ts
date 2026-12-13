import { getDb, safeParseStringArray } from "./db";
import type { EngineUnit, MealRecord } from "./decision-engine/types";
import type {
  MealBroadcast,
  PublicUserBadge,
  Restaurant,
  RestaurantComment,
  RestaurantDetail,
  RestaurantRevision,
  RestaurantWindow,
  RoomDetail,
  RoomDrawState,
  RoomMemberState,
  RoomSummary,
  UserCheckin,
  Zone,
} from "./types";

export function listZones(): Zone[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT z.id, z.name, z.description, z.sort_order, z.default_selected, z.created_at,
              COUNT(r.id) as restaurant_count
       FROM zones z
       LEFT JOIN restaurants r ON r.zone_id = z.id
       GROUP BY z.id
       ORDER BY z.sort_order ASC, z.created_at ASC`
    )
    .all() as Array<{
    id: string;
    name: string;
    description: string;
    sort_order: number;
    default_selected: number;
    created_at: string;
    restaurant_count: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    sortOrder: r.sort_order,
    defaultSelected: Boolean(r.default_selected),
    createdAt: r.created_at,
    restaurantCount: Number(r.restaurant_count),
  }));
}

export function getDefaultGroupIds(): string[] {
  const zones = listZones();
  const defaults = zones.filter((z) => z.defaultSelected).map((z) => z.id);
  return defaults.length > 0 ? defaults : zones.map((z) => z.id);
}

export function listRestaurants(): Restaurant[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT r.id, r.zone_id, z.name as zone_name, r.name, r.kind, r.area, r.tags, r.note,
              r.head_revision_id, r.created_at, r.updated_at,
              (SELECT COUNT(*) FROM comments c WHERE c.restaurant_id = r.id) as comment_count,
              (SELECT COUNT(*) FROM restaurant_revisions rv WHERE rv.restaurant_id = r.id) as revision_count
       FROM restaurants r
       JOIN zones z ON z.id = r.zone_id
       ORDER BY z.sort_order ASC, r.updated_at DESC`
    )
    .all() as Array<{
    id: string;
    zone_id: string;
    zone_name: string;
    name: string;
    kind: string;
    area: string;
    tags: string;
    note: string;
    head_revision_id: string | null;
    created_at: string;
    updated_at: string;
    comment_count: number;
    revision_count: number;
  }>;

  const winRows = db
    .prepare(
      `SELECT id, restaurant_id, name, floor_id, floor_label, tags, note
       FROM windows
       ORDER BY sort_order ASC`
    )
    .all() as Array<{
    id: string;
    restaurant_id: string;
    name: string;
    floor_id: string | null;
    floor_label: string;
    tags: string;
    note: string;
  }>;

  const winMap = new Map<string, RestaurantWindow[]>();
  for (const w of winRows) {
    const list = winMap.get(w.restaurant_id) ?? [];
    list.push({
      id: w.id,
      restaurantId: w.restaurant_id,
      name: w.name,
      floorId: w.floor_id,
      floorLabel: w.floor_label,
      tags: safeParseStringArray(w.tags),
      note: w.note,
    });
    winMap.set(w.restaurant_id, list);
  }

  const prefRows = db
    .prepare(
      `SELECT p.restaurant_id, p.type, p.created_at, u.id as user_id, u.username, u.region
       FROM preferences p
       JOIN users u ON u.id = p.user_id
       ORDER BY p.created_at DESC`
    )
    .all() as Array<{
    restaurant_id: string;
    type: "favorite" | "blacklist";
    created_at: string;
    user_id: string;
    username: string;
    region: string;
  }>;

  const checkinRows = db
    .prepare(
      `SELECT c.restaurant_id, c.created_at, u.id as user_id, u.username, u.region
       FROM checkins c
       JOIN users u ON u.id = c.user_id
       ORDER BY c.created_at DESC
       LIMIT 300`
    )
    .all() as Array<{
    restaurant_id: string;
    created_at: string;
    user_id: string;
    username: string;
    region: string;
  }>;

  const favMap = new Map<string, PublicUserBadge[]>();
  const blkMap = new Map<string, PublicUserBadge[]>();
  for (const p of prefRows) {
    const badge: PublicUserBadge = {
      userId: p.user_id,
      username: p.username,
      region: p.region,
      createdAt: p.created_at,
    };
    const target = p.type === "favorite" ? favMap : blkMap;
    const list = target.get(p.restaurant_id) ?? [];
    list.push(badge);
    target.set(p.restaurant_id, list);
  }

  const checkinMap = new Map<string, PublicUserBadge[]>();
  for (const c of checkinRows) {
    const list = checkinMap.get(c.restaurant_id) ?? [];
    if (list.length < 15) {
      list.push({
        userId: c.user_id,
        username: c.username,
        region: c.region,
        createdAt: c.created_at,
      });
      checkinMap.set(c.restaurant_id, list);
    }
  }

  return rows.map((r) => ({
    id: r.id,
    zoneId: r.zone_id,
    zoneName: r.zone_name,
    name: r.name,
    kind: r.kind === "canteen" ? "canteen" : "restaurant",
    area: r.area,
    tags: safeParseStringArray(r.tags),
    note: r.note,
    windows: winMap.get(r.id) ?? [],
    headRevisionId: r.head_revision_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    favorites: favMap.get(r.id) ?? [],
    blacklists: blkMap.get(r.id) ?? [],
    recentCheckins: checkinMap.get(r.id) ?? [],
    commentCount: Number(r.comment_count),
    revisionCount: Number(r.revision_count),
  }));
}

export function getRestaurantDetail(id: string): RestaurantDetail | null {
  const all = listRestaurants();
  const found = all.find((r) => r.id === id);
  if (!found) return null;

  const db = getDb();
  const commentRows = db
    .prepare(
      `SELECT c.id, c.restaurant_id, c.user_id, u.username, u.region as user_region, c.content, c.created_at
       FROM comments c
       JOIN users u ON u.id = c.user_id
       WHERE c.restaurant_id = ?
       ORDER BY c.created_at DESC`
    )
    .all(id) as Array<{
    id: string;
    restaurant_id: string;
    user_id: string;
    username: string;
    user_region: string;
    content: string;
    created_at: string;
  }>;

  const comments: RestaurantComment[] = commentRows.map((c) => ({
    id: c.id,
    restaurantId: c.restaurant_id,
    userId: c.user_id,
    username: c.username,
    userRegion: c.user_region,
    content: c.content,
    createdAt: c.created_at,
  }));

  return {
    ...found,
    comments,
  };
}

export function listRestaurantRevisions(
  restaurantId: string
): RestaurantRevision[] {
  const db = getDb();
  const headRow = db
    .prepare("SELECT head_revision_id FROM restaurants WHERE id = ?")
    .get(restaurantId) as { head_revision_id: string | null } | undefined;
  const headId = headRow?.head_revision_id ?? null;

  const zoneMap = new Map<string, string>();
  const zoneRows = db.prepare("SELECT id, name FROM zones").all() as Array<{
    id: string;
    name: string;
  }>;
  for (const z of zoneRows) zoneMap.set(z.id, z.name);

  const rows = db
    .prepare(
      `SELECT id, restaurant_id, parent_id, reverted_from_id, zone_id, name, tags, note,
              message, author_id, author_username, created_at
       FROM restaurant_revisions
       WHERE restaurant_id = ?
       ORDER BY created_at ASC`
    )
    .all(restaurantId) as Array<{
    id: string;
    restaurant_id: string;
    parent_id: string | null;
    reverted_from_id: string | null;
    zone_id: string;
    name: string;
    tags: string;
    note: string;
    message: string;
    author_id: string | null;
    author_username: string;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    restaurantId: r.restaurant_id,
    parentId: r.parent_id,
    revertedFromId: r.reverted_from_id,
    zoneId: r.zone_id,
    zoneName: zoneMap.get(r.zone_id) ?? "已删除区域",
    name: r.name,
    tags: safeParseStringArray(r.tags),
    note: r.note,
    message: r.message,
    authorId: r.author_id,
    authorUsername: r.author_username,
    createdAt: r.created_at,
    isHead: r.id === headId,
  }));
}

export function filterCandidatesByExclusions(
  restaurants: Restaurant[],
  exclusions: {
    excludedZoneIds?: string[];
    excludedRestaurantIds?: string[];
    excludedTags?: string[];
  }
): Restaurant[] {
  const zoneSet = new Set(exclusions.excludedZoneIds ?? []);
  const restSet = new Set(exclusions.excludedRestaurantIds ?? []);
  const tagSet = new Set(exclusions.excludedTags ?? []);

  return restaurants.filter((r) => {
    if (zoneSet.has(r.zoneId)) return false;
    if (restSet.has(r.id)) return false;
    if (tagSet.size > 0 && r.tags.some((t) => tagSet.has(t))) return false;
    return true;
  });
}

const ROOM_TTL_MS = 30 * 60 * 1000;

/** 将超过 30 分钟无活动的房间自动关闭 */
export function expireStaleRooms(): void {
  const db = getDb();
  const now = Date.now();
  const cutoff = new Date(now - ROOM_TTL_MS).toISOString();
  db.prepare(
    `UPDATE rooms
     SET status = 'closed', version = version + 1, updated_at = ?
     WHERE status != 'closed' AND updated_at <= ?`
  ).run(new Date(now).toISOString(), cutoff);
}

/**
 * 当可选大区列表或顺序变化时，递增所有未关闭房间的版本号使旧快照失效。
 * 返回受影响的房间码列表（供事务提交后广播）。
 */
export function bumpActiveRoomVersions(): string[] {
  const db = getDb();
  const rows = db
    .prepare("SELECT code FROM rooms WHERE status != 'closed'")
    .all() as Array<{ code: string }>;
  if (rows.length === 0) return [];
  db.prepare(
    "UPDATE rooms SET version = version + 1 WHERE status != 'closed'"
  ).run();
  return rows.map((r) => r.code);
}

export function listActiveRooms(): RoomSummary[] {
  expireStaleRooms();
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT rm.code, u.username as host_username, rm.status, rm.updated_at,
              r.name as result_restaurant_name,
              (SELECT COUNT(*) FROM room_members m WHERE m.room_code = rm.code) as member_count
       FROM rooms rm
       JOIN users u ON u.id = rm.host_user_id
       LEFT JOIN restaurants r ON r.id = rm.result_restaurant_id
       WHERE rm.status != 'closed'
       ORDER BY rm.updated_at DESC
       LIMIT 30`
    )
    .all() as Array<{
    code: string;
    host_username: string;
    status: "open" | "drawn" | "closed";
    updated_at: string;
    result_restaurant_name: string | null;
    member_count: number;
  }>;

  return rows.map((row) => ({
    code: row.code,
    hostUsername: row.host_username,
    status: row.status,
    memberCount: Number(row.member_count),
    resultRestaurantName: row.result_restaurant_name,
    updatedAt: row.updated_at,
  }));
}

const EMPTY_DRAW_STATE: RoomDrawState = {
  drawnIds: [],
  lockedGroupId: null,
  exhausted: false,
  egg: null,
  relaxLevel: 0,
  relaxNotes: [],
  likeCount: 0,
};

export function parseDrawState(raw: unknown): RoomDrawState {
  if (typeof raw !== "string" || !raw) return { ...EMPTY_DRAW_STATE };
  try {
    const p = JSON.parse(raw) as Partial<RoomDrawState>;
    return {
      drawnIds: Array.isArray(p.drawnIds) ? p.drawnIds : [],
      lockedGroupId: typeof p.lockedGroupId === "string" ? p.lockedGroupId : null,
      groupCandidateCount:
        typeof p.groupCandidateCount === "number"
          ? p.groupCandidateCount
          : undefined,
      exhausted: Boolean(p.exhausted),
      egg: p.egg === "kfc" ? "kfc" : null,
      relaxLevel: p.relaxLevel === 1 || p.relaxLevel === 2 ? p.relaxLevel : 0,
      relaxNotes: Array.isArray(p.relaxNotes) ? p.relaxNotes : [],
      likeCount: typeof p.likeCount === "number" ? p.likeCount : 0,
    };
  } catch {
    return { ...EMPTY_DRAW_STATE };
  }
}

export function getRoomDetail(code: string): RoomDetail | null {
  expireStaleRooms();
  const db = getDb();
  const normalizedCode = code.trim().toUpperCase();
  const room = db
    .prepare(
      `SELECT rm.code, rm.version, rm.host_user_id, u.username as host_username, rm.status,
              rm.result_restaurant_id, rm.result_reason, rm.draw_count,
              rm.group_ids, rm.draw_state,
              rm.created_at, rm.updated_at
       FROM rooms rm
       JOIN users u ON u.id = rm.host_user_id
       WHERE rm.code = ?`
    )
    .get(normalizedCode) as
    | {
        code: string;
        version: number;
        host_user_id: string;
        host_username: string;
        status: "open" | "drawn" | "closed";
        result_restaurant_id: string | null;
        result_reason: string | null;
        draw_count: number;
        group_ids: string;
        draw_state: string;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!room) return null;

  const memberRows = db
    .prepare(
      `SELECT m.user_id, u.username, u.region, m.excluded_zone_ids,
              m.excluded_restaurant_ids, m.excluded_tags,
              m.likes, m.dislikes, m.no_explore, m.ready, m.joined_at
       FROM room_members m
       JOIN users u ON u.id = m.user_id
       WHERE m.room_code = ?
       ORDER BY m.joined_at ASC`
    )
    .all(normalizedCode) as Array<{
    user_id: string;
    username: string;
    region: string;
    excluded_zone_ids: string;
    excluded_restaurant_ids: string;
    excluded_tags: string;
    likes: string;
    dislikes: string;
    no_explore: number;
    ready: number;
    joined_at: string;
  }>;

  const allRestaurants = listRestaurants();

  const personalBlacklistByUser = new Map<string, string[]>();
  for (const r of allRestaurants) {
    for (const blk of r.blacklists) {
      const list = personalBlacklistByUser.get(blk.userId) ?? [];
      list.push(r.id);
      personalBlacklistByUser.set(blk.userId, list);
    }
  }

  const mergedZones = new Set<string>();
  const mergedRestaurants = new Set<string>();
  const mergedTags = new Set<string>();

  const members: RoomMemberState[] = memberRows.map((m) => {
    const personalBlacklistIds = personalBlacklistByUser.get(m.user_id) ?? [];
    const excludedZoneIds = safeParseStringArray(m.excluded_zone_ids);
    const excludedRestaurantIds = safeParseStringArray(m.excluded_restaurant_ids);
    const excludedTags = safeParseStringArray(m.excluded_tags);

    for (const id of personalBlacklistIds) mergedRestaurants.add(id);
    for (const id of excludedZoneIds) mergedZones.add(id);
    for (const id of excludedRestaurantIds) mergedRestaurants.add(id);
    for (const tag of excludedTags) mergedTags.add(tag);

    return {
      userId: m.user_id,
      username: m.username,
      region: m.region,
      isHost: m.user_id === room.host_user_id,
      ready: Boolean(m.ready),
      personalBlacklistIds,
      excludedZoneIds,
      excludedRestaurantIds,
      excludedTags,
      likes: safeParseStringArray(m.likes),
      dislikes: safeParseStringArray(m.dislikes),
      noExplore: Boolean(m.no_explore),
      joinedAt: m.joined_at,
    };
  });

  const parsedGroupIds = safeParseStringArray(room.group_ids);
  const groupIds =
    parsedGroupIds.length > 0 ? parsedGroupIds : getDefaultGroupIds();
  const groupSet = new Set(groupIds);
  const drawState = parseDrawState(room.draw_state);

  const mergedExcludedZoneIds = Array.from(mergedZones);
  const mergedExcludedRestaurantIds = Array.from(mergedRestaurants);
  const mergedExcludedTags = Array.from(mergedTags);

  const inGroups = allRestaurants.filter((r) => groupSet.has(r.zoneId));
  const candidates = filterCandidatesByExclusions(inGroups, {
    excludedZoneIds: mergedExcludedZoneIds,
    excludedRestaurantIds: mergedExcludedRestaurantIds,
    excludedTags: mergedExcludedTags,
  });

  const resultRestaurant = room.result_restaurant_id
    ? allRestaurants.find((r) => r.id === room.result_restaurant_id) ?? null
    : null;

  return {
    code: room.code,
    version: Number(room.version),
    hostUserId: room.host_user_id,
    hostUsername: room.host_username,
    status: room.status,
    drawCount: Number(room.draw_count),
    groupIds,
    drawState,
    resultRestaurant,
    resultReason: room.result_reason,
    members,
    mergedExcludedZoneIds,
    mergedExcludedRestaurantIds,
    mergedExcludedTags,
    remainingCount: candidates.length,
    totalCount: inGroups.length,
    createdAt: room.created_at,
    updatedAt: room.updated_at,
  };
}

export function restaurantsToEngineUnits(restaurants: Restaurant[]): EngineUnit[] {
  return restaurants.map((r) => ({
    id: r.id,
    groupId: r.zoneId,
    name: r.name,
    windows:
      r.kind === "canteen" && r.windows.length > 0
        ? r.windows.map((w) => ({
            id: w.id,
            floorId: w.floorId,
            tags: w.tags,
          }))
        : [{ id: r.id, floorId: null, tags: r.tags }],
  }));
}

export function loadParticipantsMeals(
  userIds: string[]
): Map<string, Record<string, MealRecord[]>> {
  const out = new Map<string, Record<string, MealRecord[]>>();
  for (const id of userIds) out.set(id, {});
  if (userIds.length === 0) return out;

  const db = getDb();
  const placeholders = userIds.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT user_id, restaurant_id, window_id, rating,
              COALESCE(meal_date, date(created_at, '+8 hours')) as meal_date
       FROM checkins
       WHERE user_id IN (${placeholders})
       ORDER BY meal_date DESC, created_at DESC`
    )
    .all(...userIds) as Array<{
    user_id: string;
    restaurant_id: string;
    window_id: string | null;
    rating: number | null;
    meal_date: string;
  }>;

  for (const r of rows) {
    const map = out.get(r.user_id) ?? {};
    const list = map[r.restaurant_id] ?? [];
    list.push({
      windowId: r.window_id,
      date: r.meal_date,
      rating: r.rating !== null ? Number(r.rating) : null,
    });
    map[r.restaurant_id] = list;
    out.set(r.user_id, map);
  }
  return out;
}

export function listUserCheckins(userId: string): UserCheckin[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT c.id, c.restaurant_id, r.name as restaurant_name, z.name as zone_name,
              r.kind, c.window_id, w.name as window_name, c.rating,
              COALESCE(c.meal_date, date(c.created_at, '+8 hours')) as meal_date,
              c.room_code, c.created_at
       FROM checkins c
       JOIN restaurants r ON r.id = c.restaurant_id
       JOIN zones z ON z.id = r.zone_id
       LEFT JOIN windows w ON w.id = c.window_id
       WHERE c.user_id = ?
       ORDER BY meal_date DESC, c.created_at DESC
       LIMIT 100`
    )
    .all(userId) as Array<{
    id: string;
    restaurant_id: string;
    restaurant_name: string;
    zone_name: string;
    kind: string;
    window_id: string | null;
    window_name: string | null;
    rating: number | null;
    meal_date: string;
    room_code: string | null;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    restaurantId: r.restaurant_id,
    restaurantName: r.restaurant_name,
    zoneName: r.zone_name,
    kind: r.kind === "canteen" ? "canteen" : "restaurant",
    windowId: r.window_id,
    windowName: r.window_name,
    rating: r.rating !== null ? Number(r.rating) : null,
    mealDate: r.meal_date,
    roomCode: r.room_code,
    createdAt: r.created_at,
  }));
}

export function listActiveBroadcasts(): MealBroadcast[] {
  expireStaleRooms();
  const db = getDb();
  const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const rows = db
    .prepare(
      `SELECT b.id, b.room_code, b.user_id, b.username, b.user_region, b.message, b.created_at
       FROM broadcasts b
       JOIN rooms rm ON rm.code = b.room_code
       WHERE rm.status != 'closed' AND b.created_at >= ?
       ORDER BY b.created_at DESC
       LIMIT 5`
    )
    .all(since) as Array<{
    id: string;
    room_code: string;
    user_id: string;
    username: string;
    user_region: string;
    message: string;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    roomCode: r.room_code,
    userId: r.user_id,
    username: r.username,
    userRegion: r.user_region,
    message: r.message,
    createdAt: r.created_at,
  }));
}
