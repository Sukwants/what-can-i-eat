import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { generateRoomCode, getDb } from "@/lib/db";
import { getDefaultGroupIds, getRoomDetail, listActiveRooms } from "@/lib/queries";
import { insertRoomMemberWithDefaults } from "@/lib/user-defaults";

export async function GET() {
  const { error } = await requireUser();
  if (error) return error;

  return NextResponse.json({ rooms: listActiveRooms() });
}

export async function POST() {
  const { user, error } = await requireUser();
  if (error) return error;

  const db = getDb();
  let code = generateRoomCode();
  for (let i = 0; i < 10; i++) {
    const exists = db
      .prepare("SELECT code FROM rooms WHERE code = ?")
      .get(code);
    if (!exists) break;
    code = generateRoomCode();
  }

  const now = new Date().toISOString();
  const groupIdsJson = JSON.stringify(getDefaultGroupIds());
  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT INTO rooms (code, host_user_id, status, draw_count, group_ids, draw_state, created_at, updated_at)
       VALUES (?, ?, 'open', 0, ?, '{}', ?, ?)`
    ).run(code, user.id, groupIdsJson, now, now);

    insertRoomMemberWithDefaults(db, code, user.id, now, false);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  return NextResponse.json({ room: getRoomDetail(code) }, { status: 201 });
}
