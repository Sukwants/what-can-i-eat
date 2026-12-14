import { NextRequest } from "next/server";
import { authenticateBotToken, verifyBotSecret } from "@/lib/bot-auth";
import { botErrorResponse, botJson, checkBotRateLimit } from "@/lib/bot-http";
import { getDb } from "@/lib/db";

export async function GET(req: NextRequest) {
  try {
    verifyBotSecret(req);
    const { user } = authenticateBotToken(req, getDb());
    checkBotRateLimit("read_room", user.id);
    return botJson({ userId: user.id });
  } catch (err) {
    return botErrorResponse(err);
  }
}
