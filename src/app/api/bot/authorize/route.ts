import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import {
  approveAuthorizationRequest,
  isValidTicketFormat,
  rejectAuthorizationRequest,
  sha256Hex,
  verifyAuthCsrfToken,
} from "@/lib/bot-auth";
import { getDb } from "@/lib/db";

function noStoreJson(payload: unknown, status = 200): NextResponse {
  return NextResponse.json(payload, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

function isSameOriginRequest(req: NextRequest): boolean {
  const fetchSite = req.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }

  const origin = req.headers.get("origin");
  if (origin) {
    const host =
      req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
      req.headers.get("host")?.trim() ||
      req.nextUrl.host;
    try {
      const originUrl = new URL(origin);
      if (originUrl.host !== host) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) {
    return noStoreJson({ error: "跨站请求被拒绝" }, 403);
  }

  const { user, error } = await requireUser();
  if (error) {
    error.headers.set("Cache-Control", "no-store");
    return error;
  }

  let body: {
    ticket?: unknown;
    decision?: unknown;
    csrfToken?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return noStoreJson({ error: "请求格式错误" }, 400);
  }

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    typeof body.ticket !== "string" ||
    !isValidTicketFormat(body.ticket) ||
    (body.decision !== "approve" && body.decision !== "reject") ||
    typeof body.csrfToken !== "string"
  ) {
    return noStoreJson({ error: "请求参数无效" }, 400);
  }

  const db = getDb();
  const ticketHash = sha256Hex(body.ticket);
  if (!verifyAuthCsrfToken(user.id, ticketHash, body.csrfToken, db)) {
    return noStoreJson({ error: "CSRF 校验失败，请刷新页面后重试" }, 403);
  }

  if (body.decision === "reject") {
    const result = rejectAuthorizationRequest(body.ticket, user, db);
    return noStoreJson(
      {
        status: result.status,
        message: result.message,
        ...(result.ok ? {} : { error: result.message }),
      },
      result.httpStatus
    );
  }

  const result = await approveAuthorizationRequest(body.ticket, user, { db });
  return noStoreJson(
    {
      status: result.status,
      message: result.message,
      ...(result.ok ? {} : { error: result.message }),
    },
    result.httpStatus
  );
}
