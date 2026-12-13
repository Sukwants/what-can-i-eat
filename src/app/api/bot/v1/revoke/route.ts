import { NextRequest } from "next/server";
import {
  authenticateBotToken,
  revokeBotTokenById,
  verifyBotSecret,
} from "@/lib/bot-auth";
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
import { getDb, withImmediateTransaction } from "@/lib/db";

const PATH = "/api/bot/v1/revoke";

export async function POST(req: NextRequest) {
  try {
    const clientId = verifyBotSecret(req);
    const db = getDb();
    const { tokenId, user } = authenticateBotToken(req, db);
    checkBotRateLimit("revoke", user.id);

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

      revokeBotTokenById(tokenId, db);
      const payload = { ok: true };
      saveIdempotencyInTx(db, {
        ...idemParams,
        statusCode: 200,
        responseBody: payload,
      });
      return { statusCode: 200, payload };
    });

    return botJson(outcome.payload, outcome.statusCode);
  } catch (err) {
    return botErrorResponse(err);
  }
}
