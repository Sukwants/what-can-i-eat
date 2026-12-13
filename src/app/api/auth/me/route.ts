import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import type { RoundConditionDefaults } from "@/lib/types";
import {
  getUserRoundDefaults,
  upsertUserRoundDefaults,
} from "@/lib/user-defaults";

export async function GET() {
  const { user, error } = await requireUser();
  if (error) return error;

  const db = getDb();
  const checkins = db
    .prepare(
      `SELECT c.id, c.restaurant_id, r.name as restaurant_name, z.name as zone_name, c.room_code, c.created_at
       FROM checkins c
       JOIN restaurants r ON r.id = c.restaurant_id
       JOIN zones z ON z.id = r.zone_id
       WHERE c.user_id = ?
       ORDER BY c.created_at DESC
       LIMIT 30`
    )
    .all(user.id) as Array<{
    id: string;
    restaurant_id: string;
    restaurant_name: string;
    zone_name: string;
    room_code: string | null;
    created_at: string;
  }>;

  const defaultConditions =
    user.defaultConditions ?? getUserRoundDefaults(user.id, db);

  return NextResponse.json({
    user: { ...user, defaultConditions },
    defaultConditions,
    checkins: checkins.map((c) => ({
      id: c.id,
      restaurantId: c.restaurant_id,
      restaurantName: c.restaurant_name,
      zoneName: c.zone_name,
      roomCode: c.room_code,
      createdAt: c.created_at,
    })),
  });
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((item) => typeof item === "string");
}

export async function PATCH(req: NextRequest) {
  const { user, error } = await requireUser();
  if (error) return error;

  let body: {
    region?: string;
    defaultConditions?: Partial<RoundConditionDefaults>;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
  }

  const hasRegion = body.region !== undefined;
  const hasDefaults = body.defaultConditions !== undefined;
  if (!hasRegion && !hasDefaults) {
    return NextResponse.json({ error: "缺少要更新的字段" }, { status: 400 });
  }

  const db = getDb();
  let nextRegion = user.region;
  let nextDefaults =
    user.defaultConditions ?? getUserRoundDefaults(user.id, db);

  if (hasRegion) {
    if (typeof body.region !== "string") {
      return NextResponse.json({ error: "地区格式错误" }, { status: 400 });
    }
    const region = body.region.trim().slice(0, 20);
    if (!region) {
      return NextResponse.json({ error: "地区不能为空" }, { status: 400 });
    }
    db.prepare("UPDATE users SET region = ? WHERE id = ?").run(region, user.id);
    nextRegion = region;
  }

  if (hasDefaults) {
    const raw = body.defaultConditions;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return NextResponse.json({ error: "缺省条件格式错误" }, { status: 400 });
    }
    const patch: Partial<RoundConditionDefaults> = {};
    if (raw.likes !== undefined) {
      if (!isStringArray(raw.likes)) {
        return NextResponse.json({ error: "likes 格式错误" }, { status: 400 });
      }
      patch.likes = raw.likes;
    }
    if (raw.dislikes !== undefined) {
      if (!isStringArray(raw.dislikes)) {
        return NextResponse.json({ error: "dislikes 格式错误" }, { status: 400 });
      }
      patch.dislikes = raw.dislikes;
    }
    if (raw.noExplore !== undefined) {
      if (typeof raw.noExplore !== "boolean") {
        return NextResponse.json(
          { error: "noExplore 格式错误" },
          { status: 400 }
        );
      }
      patch.noExplore = raw.noExplore;
    }
    if (raw.excludedZoneIds !== undefined) {
      if (!isStringArray(raw.excludedZoneIds)) {
        return NextResponse.json(
          { error: "excludedZoneIds 格式错误" },
          { status: 400 }
        );
      }
      patch.excludedZoneIds = raw.excludedZoneIds;
    }
    if (raw.excludedRestaurantIds !== undefined) {
      if (!isStringArray(raw.excludedRestaurantIds)) {
        return NextResponse.json(
          { error: "excludedRestaurantIds 格式错误" },
          { status: 400 }
        );
      }
      patch.excludedRestaurantIds = raw.excludedRestaurantIds;
    }
    if (raw.excludedTags !== undefined) {
      if (!isStringArray(raw.excludedTags)) {
        return NextResponse.json(
          { error: "excludedTags 格式错误" },
          { status: 400 }
        );
      }
      patch.excludedTags = raw.excludedTags;
    }

    nextDefaults = upsertUserRoundDefaults(user.id, patch, db);
  }

  return NextResponse.json({
    user: { ...user, region: nextRegion, defaultConditions: nextDefaults },
    defaultConditions: nextDefaults,
  });
}
