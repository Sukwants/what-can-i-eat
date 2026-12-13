import { NextRequest } from "next/server";
import {
  pollAuthorizationByState,
  validateAuthState,
  verifyBotSecret,
} from "@/lib/bot-auth";
import {
  botErrorResponse,
  botJson,
  checkBotRateLimit,
} from "@/lib/bot-http";
import { getDb } from "@/lib/db";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ state: string }> }
) {
  try {
    const clientId = verifyBotSecret(req);
    const { state: rawState } = await context.params;
    const state = validateAuthState(rawState);
    checkBotRateLimit("auth_poll", `${clientId}:${state}`);

    const result = pollAuthorizationByState(state, getDb());
    return botJson(result, 200);
  } catch (err) {
    return botErrorResponse(err);
  }
}
