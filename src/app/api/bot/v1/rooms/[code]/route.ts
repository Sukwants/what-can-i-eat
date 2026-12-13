import { NextRequest } from "next/server";
import { authenticateBotToken, verifyBotSecret } from "@/lib/bot-auth";
import {
  BotApiError,
  botErrorResponse,
  botJson,
  checkBotRateLimit,
  parseBotRoomCode,
} from "@/lib/bot-http";
import { toBotRoomSnapshot } from "@/lib/bot-snapshot";
import { getDb } from "@/lib/db";
import { getRoomDetail } from "@/lib/queries";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ code: string }> }
) {
  try {
    verifyBotSecret(req);
    const db = getDb();
    const { user } = authenticateBotToken(req, db);
    checkBotRateLimit("read_room", user.id);

    const { code: rawCode } = await context.params;
    const code = parseBotRoomCode(rawCode);
    const room = getRoomDetail(code);
    if (!room) {
      throw new BotApiError(404, "ROOM_NOT_FOUND", "房间不存在");
    }

    return botJson({ room: toBotRoomSnapshot(room, user) }, 200);
  } catch (err) {
    return botErrorResponse(err);
  }
}
