import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { getDb, withImmediateTransaction } from "@/lib/db";
import { bumpActiveRoomVersions, listZones } from "@/lib/queries";
import { emitRoomUpdate } from "@/lib/room-events";

export async function GET() {
  const { error } = await requireAdmin();
  if (error) return error;
  return NextResponse.json({ zones: listZones() });
}

export async function POST(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: { name?: string; description?: string; sortOrder?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
  }

  const name = (body.name ?? "").trim();
  const description = (body.description ?? "").trim().slice(0, 120);
  if (!name || name.length > 32) {
    return NextResponse.json(
      { error: "大区域名称不能为空且不超过 32 字符" },
      { status: 400 }
    );
  }

  const db = getDb();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  let sortOrder = 0;
  let affectedRooms: string[] = [];
  try {
    withImmediateTransaction(db, () => {
      const maxRow = db
        .prepare("SELECT COALESCE(MAX(sort_order), 0) as max_order FROM zones")
        .get() as { max_order: number };
      sortOrder =
        typeof body.sortOrder === "number"
          ? body.sortOrder
          : Number(maxRow.max_order) + 1;

      db.prepare(
        `INSERT INTO zones (id, name, description, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(id, name, description, sortOrder, now);
      affectedRooms = bumpActiveRoomVersions();
    });
  } catch {
    return NextResponse.json({ error: "该大区域名称已存在" }, { status: 409 });
  }

  for (const code of affectedRooms) {
    emitRoomUpdate(code);
  }

  return NextResponse.json(
    {
      zone: { id, name, description, sortOrder, createdAt: now, restaurantCount: 0 },
    },
    { status: 201 }
  );
}
