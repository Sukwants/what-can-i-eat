import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { listUserBotTokens, revokeUserBotToken } from "@/lib/bot-auth";
import { getDb } from "@/lib/db";

export async function GET() {
  const { user, error } = await requireUser();
  if (error) return error;

  const tokens = listUserBotTokens(user.id, getDb());
  return NextResponse.json(
    { tokens },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function DELETE(req: NextRequest) {
  const { user, error } = await requireUser();
  if (error) return error;

  let body: { id?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
  }

  if (typeof body?.id !== "string" || !body.id.trim()) {
    return NextResponse.json({ error: "缺少令牌 ID" }, { status: 400 });
  }

  const db = getDb();
  const revoked = revokeUserBotToken(user.id, body.id.trim(), db);
  if (!revoked) {
    return NextResponse.json(
      { error: "令牌不存在或已撤销" },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    { ok: true, tokens: listUserBotTokens(user.id, db) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
