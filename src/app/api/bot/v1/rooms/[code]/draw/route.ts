import { NextRequest } from "next/server";
import { authenticateBotToken, verifyBotSecret } from "@/lib/bot-auth";
import {
  BotApiError,
  botErrorResponse,
  botJson,
  checkBotRateLimit,
  checkIdempotencyInTx,
  hashRequestBody,
  parseBotRoomCode,
  parseIdempotencyKey,
  parseNonNegativeVersion,
  parseStrictJsonObject,
  saveIdempotencyInTx,
} from "@/lib/bot-http";
import { toBotRoomSnapshot } from "@/lib/bot-snapshot";
import { getDb, withImmediateTransaction } from "@/lib/db";
import { emitRoomUpdate } from "@/lib/room-events";
import { drawRoomInTx } from "@/lib/room-service";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ code: string }> }
) {
  try {
    const clientId = verifyBotSecret(req);
    const db = getDb();
    const { user } = authenticateBotToken(req, db);
    checkBotRateLimit("write_room", user.id);

    const idempotencyKey = parseIdempotencyKey(req);
    const { code: rawCode } = await context.params;
    const code = parseBotRoomCode(rawCode);
    const body = await parseStrictJsonObject(req, [
      "version",
      "stage",
      "redraw",
    ]);

    const version = parseNonNegativeVersion(body.version);
    if (body.stage !== "group" && body.stage !== "place") {
      throw new BotApiError(
        400,
        "INVALID_REQUEST",
        "stage 必须为 group 或 place"
      );
    }
    if (typeof body.redraw !== "boolean") {
      throw new BotApiError(400, "INVALID_REQUEST", "redraw 必须为布尔值");
    }
    const stage = body.stage;
    const redraw = body.redraw;

    const path = `/api/bot/v1/rooms/${code}/draw`;
    const requestHash = hashRequestBody({ version, stage, redraw });

    const outcome = withImmediateTransaction(db, () => {
      const idemParams = {
        clientId,
        userScope: user.id,
        idempotencyKey,
        method: "POST",
        path,
        requestHash,
      };
      const hit = checkIdempotencyInTx(db, idemParams);
      if (hit) {
        return {
          cached: true as const,
          statusCode: hit.statusCode,
          payload: hit.responseBody,
        };
      }

      const room = drawRoomInTx({
        code,
        user,
        stage,
        redraw,
        expectedVersion: version,
      });
      const payload = { room: toBotRoomSnapshot(room, user) };
      saveIdempotencyInTx(db, {
        ...idemParams,
        statusCode: 200,
        responseBody: payload,
      });
      return {
        cached: false as const,
        statusCode: 200,
        payload,
      };
    });

    if (!outcome.cached) {
      emitRoomUpdate(code);
    }

    return botJson(outcome.payload, outcome.statusCode);
  } catch (err) {
    return botErrorResponse(err);
  }
}
