import { NextRequest } from "next/server";
import {
  createAuthorizationRequestInTx,
  resolvePublicOrigin,
  validateAuthState,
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

const PATH = "/api/bot/v1/authorizations";

export async function POST(req: NextRequest) {
  try {
    const clientId = verifyBotSecret(req);
    checkBotRateLimit("auth", clientId);

    const idempotencyKey = parseIdempotencyKey(req);
    const body = await parseStrictJsonObject(req, ["state"]);
    const state = validateAuthState(body.state);
    const requestHash = hashRequestBody({ state });
    const origin = resolvePublicOrigin(req);

    const db = getDb();
    const outcome = withImmediateTransaction(db, () => {
      const idemParams = {
        clientId,
        userScope: "anonymous",
        idempotencyKey,
        method: "POST",
        path: PATH,
        requestHash,
      };
      const hit = checkIdempotencyInTx(db, idemParams);
      if (hit) {
        return { statusCode: hit.statusCode, payload: hit.responseBody };
      }

      const payload = createAuthorizationRequestInTx(db, state, origin);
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
