import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getDb, withImmediateTransaction } from "@/lib/db";
import { listActiveRooms } from "@/lib/queries";
import { createRoomInTx } from "@/lib/room-service";

export async function GET() {
  const { error } = await requireUser();
  if (error) return error;

  return NextResponse.json({ rooms: listActiveRooms() });
}

export async function POST() {
  const { user, error } = await requireUser();
  if (error) return error;

  const db = getDb();
  const room = withImmediateTransaction(db, () => createRoomInTx(user, db));

  return NextResponse.json({ room }, { status: 201 });
}
