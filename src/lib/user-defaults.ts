import type { DatabaseSync } from "node:sqlite";
import { getDb, safeParseStringArray } from "./db";
import type { RoundConditionDefaults } from "./types";

const MAX_ITEMS_PER_LIST = 200;
const MAX_ITEM_LENGTH = 100;

export function emptyRoundConditionDefaults(): RoundConditionDefaults {
  return {
    likes: [],
    dislikes: [],
    noExplore: false,
    excludedZoneIds: [],
    excludedRestaurantIds: [],
    excludedTags: [],
  };
}

function sanitizeStringList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, MAX_ITEM_LENGTH);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_ITEMS_PER_LIST) break;
  }
  return out;
}

export function normalizeRoundConditionDefaults(
  input: Partial<RoundConditionDefaults>,
  fallback: RoundConditionDefaults = emptyRoundConditionDefaults()
): RoundConditionDefaults {
  const likes =
    input.likes !== undefined ? sanitizeStringList(input.likes) : [...fallback.likes];
  const rawDislikes =
    input.dislikes !== undefined
      ? sanitizeStringList(input.dislikes)
      : [...fallback.dislikes];
  const likeSet = new Set(likes);
  const dislikes = rawDislikes.filter((x) => !likeSet.has(x));

  return {
    likes,
    dislikes,
    noExplore:
      typeof input.noExplore === "boolean" ? input.noExplore : fallback.noExplore,
    excludedZoneIds:
      input.excludedZoneIds !== undefined
        ? sanitizeStringList(input.excludedZoneIds)
        : [...fallback.excludedZoneIds],
    excludedRestaurantIds:
      input.excludedRestaurantIds !== undefined
        ? sanitizeStringList(input.excludedRestaurantIds)
        : [...fallback.excludedRestaurantIds],
    excludedTags:
      input.excludedTags !== undefined
        ? sanitizeStringList(input.excludedTags)
        : [...fallback.excludedTags],
  };
}

export function getUserRoundDefaults(
  userId: string,
  db: DatabaseSync = getDb()
): RoundConditionDefaults {
  const row = db
    .prepare(
      `SELECT likes, dislikes, no_explore,
              excluded_zone_ids, excluded_restaurant_ids, excluded_tags
       FROM user_round_defaults
       WHERE user_id = ?`
    )
    .get(userId) as
    | {
        likes: string;
        dislikes: string;
        no_explore: number;
        excluded_zone_ids: string;
        excluded_restaurant_ids: string;
        excluded_tags: string;
      }
    | undefined;

  if (!row) return emptyRoundConditionDefaults();

  return {
    likes: safeParseStringArray(row.likes),
    dislikes: safeParseStringArray(row.dislikes),
    noExplore: Boolean(row.no_explore),
    excludedZoneIds: safeParseStringArray(row.excluded_zone_ids),
    excludedRestaurantIds: safeParseStringArray(row.excluded_restaurant_ids),
    excludedTags: safeParseStringArray(row.excluded_tags),
  };
}

export function upsertUserRoundDefaults(
  userId: string,
  patch: Partial<RoundConditionDefaults>,
  db: DatabaseSync = getDb()
): RoundConditionDefaults {
  const current = getUserRoundDefaults(userId, db);
  const next = normalizeRoundConditionDefaults(patch, current);
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO user_round_defaults
      (user_id, likes, dislikes, no_explore, excluded_zone_ids, excluded_restaurant_ids, excluded_tags, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       likes = excluded.likes,
       dislikes = excluded.dislikes,
       no_explore = excluded.no_explore,
       excluded_zone_ids = excluded.excluded_zone_ids,
       excluded_restaurant_ids = excluded.excluded_restaurant_ids,
       excluded_tags = excluded.excluded_tags,
       updated_at = excluded.updated_at`
  ).run(
    userId,
    JSON.stringify(next.likes),
    JSON.stringify(next.dislikes),
    next.noExplore ? 1 : 0,
    JSON.stringify(next.excludedZoneIds),
    JSON.stringify(next.excludedRestaurantIds),
    JSON.stringify(next.excludedTags),
    now
  );

  return next;
}

export interface RoomMemberSeedRow {
  excluded_zone_ids: string;
  excluded_restaurant_ids: string;
  excluded_tags: string;
  likes: string;
  dislikes: string;
  no_explore: number;
  ready: number;
}

/**
 * 为新加入房间的成员写入一行记录，自动复制用户的本轮条件个人缺省值。
 * 若该成员行已存在（INSERT OR IGNORE），不会覆盖已有条件。
 */
export function insertRoomMemberWithDefaults(
  db: DatabaseSync,
  roomCode: string,
  userId: string,
  now: string,
  ready = false
): RoomMemberSeedRow {
  const defaults = getUserRoundDefaults(userId, db);
  const seed: RoomMemberSeedRow = {
    excluded_zone_ids: JSON.stringify(defaults.excludedZoneIds),
    excluded_restaurant_ids: JSON.stringify(defaults.excludedRestaurantIds),
    excluded_tags: JSON.stringify(defaults.excludedTags),
    likes: JSON.stringify(defaults.likes),
    dislikes: JSON.stringify(defaults.dislikes),
    no_explore: defaults.noExplore ? 1 : 0,
    ready: ready ? 1 : 0,
  };

  db.prepare(
    `INSERT OR IGNORE INTO room_members
      (room_code, user_id, excluded_zone_ids, excluded_restaurant_ids, excluded_tags,
       likes, dislikes, no_explore, ready, joined_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    roomCode,
    userId,
    seed.excluded_zone_ids,
    seed.excluded_restaurant_ids,
    seed.excluded_tags,
    seed.likes,
    seed.dislikes,
    seed.no_explore,
    seed.ready,
    now
  );

  return seed;
}
