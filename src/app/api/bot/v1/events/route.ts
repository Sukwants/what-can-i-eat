import type { NextRequest } from "next/server";
import { verifyBotSecret } from "@/lib/bot-auth";
import {
  BotApiError,
  botErrorResponse,
  checkBotRateLimit,
} from "@/lib/bot-http";
import { getDb } from "@/lib/db";
import { expireStaleRooms } from "@/lib/queries";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    checkBotRateLimit("read_room", verifyBotSecret(req) + ":stream");
    const raw = req.headers.get("last-event-id");
    if (
      raw !== null &&
      (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))
    ) {
      throw new BotApiError(400, "INVALID_REQUEST", "无效的事件序号");
    }
    const db = getDb();
    const prune = () =>
      db
        .prepare("DELETE FROM bot_events WHERE created_ms < ?")
        .run(Date.now() - 86400000);
    prune();
    const { first, last } = db
      .prepare(
        `
      SELECT (SELECT min(id) FROM bot_events) AS first,
        coalesce((SELECT seq FROM sqlite_sequence WHERE name='bot_events'), 0) AS last
    `,
      )
      .get() as { first: number | null; last: number };
    const reset =
      raw === null ||
      Number(raw) < (first ?? last + 1) - 1 ||
      Number(raw) > last;
    let cursor = reset ? last : Number(raw);
    const rows =
      db.prepare(`SELECT id, type, room_id AS roomId, code, version, created_ms AS createdAt
      FROM bot_events WHERE id > ? ORDER BY id LIMIT 100`);
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | undefined;
    let stopped = false;
    function stop() {
      stopped = true;
      clearInterval(timer);
      req.signal.removeEventListener("abort", stop);
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let nextHeartbeat = 0;
        const send = (data: string) =>
          controller.enqueue(encoder.encode(data + "\n\n"));
        const tick = () => {
          try {
            if (stopped || !controller.desiredSize) return;
            if (Date.now() >= nextHeartbeat) {
              expireStaleRooms();
              prune();
              nextHeartbeat = Date.now() + 15000;
              send(": heartbeat");
            }
            for (const row of rows.all(cursor)) {
              cursor = Number(row.id);
              send(
                "id: " +
                  cursor +
                  "\nevent: " +
                  row.type +
                  "\ndata: " +
                  JSON.stringify(row),
              );
            }
          } catch (err) {
            stop();
            controller.error(err);
          }
        };
        if (req.signal.aborted) return controller.close();
        req.signal.addEventListener("abort", stop, { once: true });
        if (reset) send("id: " + cursor + "\nevent: reset\ndata: {}");
        timer = setInterval(tick, 500);
        tick();
      },
      cancel: stop,
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (err) {
    return botErrorResponse(err);
  }
}
