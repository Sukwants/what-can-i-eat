import { NextRequest } from "next/server";
import { authenticateBotToken, verifyBotSecret } from "@/lib/bot-auth";
import {
  botErrorResponse,
  botJson,
  checkBotRateLimit,
  checkIdempotencyInTx,
  hashRequestBody,
  parseIdempotencyKey,
  parseStrictJsonObject,
  saveIdempotencyInTx,
} from "@/lib/bot-http";
import { toBotRoomSnapshot } from "@/lib/bot-snapshot";
import { getDb, withImmediateTransaction } from "@/lib/db";
import { createRoomInTx } from "@/lib/room-service";

const PATH = "/api/bot/v1/rooms";

export async function POST(req: NextRequest) {
  try {
    const clientId = verifyBotSecret(req);
    const db = getDb();
    const { user } = authenticateBotToken(req, db);
    checkBotRateLimit("create_room", user.id);

    const idempotencyKey = parseIdempotencyKey(req);
    const body = await parseStrictJsonObject(req, []);
    const requestHash = hashRequestBody(body);

    const outcome = withImmediateTransaction(db, () => {
      const idemParams = {
        clientId,
        userScope: user.id,
        idempotencyKey,
        method: "POST",
        path: PATH,
        requestHash,
      };
      const hit = checkIdempotencyInTx(db, idemParams);
      if (hit) {
        return { statusCode: hit.statusCode, payload: hit.responseBody };
      }

      const room = createRoomInTx(user, db);
      const payload = { room: toBotRoomSnapshot(room, user) };
      saveIdempotencyInTx(db, {
        ...idemParams,
        statusCode: 201,
        responseBody: payload,
      });
      return { statusCode: 201, payload };
    });

    return botJson(outcome.payload, outcome.statusCode);
  } catch (err) {
    return botErrorResponse(err);
  }
}
