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
import { updateMemberReadyInTx } from "@/lib/room-service";

export async function PATCH(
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
    const body = await parseStrictJsonObject(req, ["version", "ready"]);

    const version = parseNonNegativeVersion(body.version);
    if (typeof body.ready !== "boolean") {
      throw new BotApiError(400, "INVALID_REQUEST", "ready 必须为布尔值");
    }
    const ready = body.ready;

    const path = `/api/bot/v1/rooms/${code}/member`;
    const requestHash = hashRequestBody({ version, ready });

    const outcome = withImmediateTransaction(db, () => {
      const idemParams = {
        clientId,
        userScope: user.id,
        idempotencyKey,
        method: "PATCH",
        path,
        requestHash,
      };
      const hit = checkIdempotencyInTx(db, idemParams);
      if (hit) {
        return {
          cached: true as const,
          noCandidates: false as const,
          statusCode: hit.statusCode,
          payload: hit.responseBody,
        };
      }

      const result = updateMemberReadyInTx(
        { code, user, ready, expectedVersion: version },
        db
      );
      if (result.autoDrawNoCandidates) {
        return {
          cached: false as const,
          noCandidates: true as const,
          statusCode: 422,
          payload: null,
        };
      }

      const payload = { room: toBotRoomSnapshot(result.room, user) };
      saveIdempotencyInTx(db, {
        ...idemParams,
        statusCode: 200,
        responseBody: payload,
      });
      return {
        cached: false as const,
        noCandidates: false as const,
        statusCode: 200,
        payload,
      };
    });

    if (!outcome.cached) {
      emitRoomUpdate(code);
    }
    if (outcome.noCandidates) {
      throw new BotApiError(
        422,
        "NO_CANDIDATES",
        "所选大区域内没有可用餐厅，已保留就绪状态，请调整大区域后再试"
      );
    }

    return botJson(outcome.payload, outcome.statusCode);
  } catch (err) {
    return botErrorResponse(err);
  }
}
