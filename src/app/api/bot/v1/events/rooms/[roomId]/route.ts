import type { NextRequest } from "next/server";
import { verifyBotSecret } from "@/lib/bot-auth";
import {
  BotApiError,
  botErrorResponse,
  botJson,
  checkBotRateLimit,
  parseBotRoomCode,
} from "@/lib/bot-http";
import { getRoomDetail } from "@/lib/queries";
import { toBotRoomSnapshot } from "@/lib/bot-snapshot";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ roomId: string }> },
) {
  try {
    checkBotRateLimit("read_room", verifyBotSecret(req) + ":snapshots");
    const { roomId } = await context.params;
    const code = parseBotRoomCode(roomId.split(":")[0]);
    const detail = getRoomDetail(code);
    // A bare code is only used to migrate legacy bindings.
    if (
      !detail ||
      (roomId !== code && roomId !== code + ":" + detail.createdAt)
    ) {
      throw new BotApiError(404, "ROOM_NOT_FOUND", "房间不存在");
    }
    if (detail.status === "closed")
      throw new BotApiError(410, "ROOM_CLOSED", "房间已关闭");
    return botJson({ room: toBotRoomSnapshot(detail, null) });
  } catch (err) {
    return botErrorResponse(err);
  }
}
