import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

const SHARED_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const PUBLIC_ORIGIN = "https://eat.jeefy.top";

let tmpDir = "";

function hex64(seed: string): string {
  return crypto.createHash("sha256").update(seed).digest("hex");
}

function makeBotReq(
  urlPath: string,
  options: {
    method?: string;
    body?: unknown;
    rawBody?: string;
    secret?: string | null;
    token?: string | null;
    idempotencyKey?: string | null;
  } = {}
): NextRequest {
  const headers = new Headers();
  if (options.secret !== null) {
    headers.set("X-Bot-Secret", options.secret ?? SHARED_SECRET);
  }
  if (options.token) {
    headers.set("Authorization", `Bearer ${options.token}`);
  }
  if (options.idempotencyKey !== undefined && options.idempotencyKey !== null) {
    headers.set("Idempotency-Key", options.idempotencyKey);
  }
  const method = options.method ?? "GET";
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers.set("Content-Type", "application/json");
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers.set("Content-Type", "application/json");
  }

  return new NextRequest(`${PUBLIC_ORIGIN}${urlPath}`, {
    method,
    headers,
    body,
  });
}

describe("QQ 机器人网站接口 v1 (Issue #9)", () => {
  let hostToken = "";
  let guestToken = "";
  let hostUserId = "";
  let guestUserId = "";
  let adminUserId = "";

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "eat-bot-api-test-"));
    process.env.EAT_DB_PATH = path.join(tmpDir, "eat.db");
    process.env.SITE_SHARED_SECRET = SHARED_SECRET;
    process.env.SITE_PUBLIC_ORIGIN = PUBLIC_ORIGIN;

    const { getDb } = await import("./db");
    const db = getDb();
    const now = new Date().toISOString();

    hostUserId = "u-host-1";
    guestUserId = "u-guest-2";
    const adminRow = db
      .prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1")
      .get() as { id: string };
    adminUserId = adminRow.id;

    db.prepare(
      "INSERT INTO users (id, username, token, role, region, created_at) VALUES (?, ?, ?, 'user', '上海', ?)"
    ).run(hostUserId, "小林", "web-tok-host", now);
    db.prepare(
      "INSERT INTO users (id, username, token, role, region, created_at) VALUES (?, ?, ?, 'user', '未设置', ?)"
    ).run(guestUserId, "小周", "web-tok-guest", now);

    // 设置个人缺省值与拉黑
    const { upsertUserRoundDefaults } = await import("./user-defaults");
    upsertUserRoundDefaults(
      hostUserId,
      { likes: ["面食", "日料", "火锅"], dislikes: [], noExplore: false },
      db
    );
    upsertUserRoundDefaults(
      guestUserId,
      { likes: [], dislikes: ["辣"], noExplore: true },
      db
    );

    const anyRest = db
      .prepare("SELECT id FROM restaurants LIMIT 1")
      .get() as { id: string };
    db.prepare(
      "INSERT INTO preferences (user_id, restaurant_id, type, created_at) VALUES (?, ?, 'blacklist', ?)"
    ).run(hostUserId, anyRest.id, now);
  });

  it("事件流鉴权、初始化游标与断点重放", async () => {
    const stream = await import("../app/api/bot/v1/events/route");
    const db = (await import("./db")).getDb();
    assert.equal((await stream.GET(makeBotReq("/", { secret: null }))).status, 401);
    const initial = await stream.GET(makeBotReq("/"));
    const reader = initial.body!.getReader();
    const reset = new TextDecoder().decode((await reader.read()).value);
    assert.match(reset, /event: reset/);
    await reader.cancel();
    db.prepare("INSERT INTO bot_events(type, room_id, code, version) VALUES ('room.updated','AB23:t','AB23',2)").run();
    const request = makeBotReq("/");
    request.headers.set("Last-Event-ID", reset.match(/id: (\d+)/)![1]);
    const replay = (await stream.GET(request)).body!.getReader();
    await replay.read(); // heartbeat
    assert.match(new TextDecoder().decode((await replay.read()).value), /event: room.updated/);
    await replay.cancel();
  });

  after(async () => {
    if (tmpDir) {
      (await import("./db")).getDb().close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("鉴权：缺失或错误的 X-Bot-Secret 返回 401 BOT_UNAUTHORIZED，且响应带 Cache-Control: no-store", async () => {
    const authRoute = await import("../app/api/bot/v1/authorizations/route");
    const res = await authRoute.POST(
      makeBotReq("/api/bot/v1/authorizations", {
        method: "POST",
        secret: "wrong-secret",
        idempotencyKey: hex64("unauth-1"),
        body: { state: hex64("state-unauth-1") },
      })
    );
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const data = await res.json();
    assert.equal(data.error.code, "BOT_UNAUTHORIZED");
  });

  it("授权轮询全流程：生成一次性链接、幂等重放不延有效期、轮询 pending/approved/consumed/rejected/expired、并发轮询只领一次令牌", async () => {
    const authRoute = await import("../app/api/bot/v1/authorizations/route");
    const pollRoute = await import(
      "../app/api/bot/v1/authorizations/[state]/route"
    );
    const {
      approveAuthorizationRequest,
      getAuthorizationRequestByTicket,
      rejectAuthorizationRequest,
      verifyAuthCsrfToken,
      computeAuthCsrfToken,
    } = await import("./bot-auth");
    const { getDb } = await import("./db");
    const { verifyCredentials } = await import("./auth");

    const db = getDb();
    const hostUser = verifyCredentials("小林", "web-tok-host")!;
    const guestUser = verifyCredentials("小周", "web-tok-guest")!;

    // 1. POST /authorizations 申请授权链接（含白名单校验）
    const badExtra = await authRoute.POST(
      makeBotReq("/api/bot/v1/authorizations", {
        method: "POST",
        idempotencyKey: hex64("auth-extra"),
        body: { state: hex64("s-extra"), userId: hostUserId },
      })
    );
    assert.equal(badExtra.status, 400);
    assert.equal((await badExtra.json()).error.code, "INVALID_REQUEST");

    const state1 = hex64("login-host-1");
    const idem1 = hex64("idem-auth-1");
    const r1 = await authRoute.POST(
      makeBotReq("/api/bot/v1/authorizations", {
        method: "POST",
        idempotencyKey: idem1,
        body: { state: state1 },
      })
    );
    assert.equal(r1.status, 201);
    assert.equal(r1.headers.get("cache-control"), "no-store");
    const d1 = await r1.json();
    assert.match(
      d1.authorizationUrl,
      /^https:\/\/eat\.jeefy\.top\/bot\/authorize\/[A-Za-z0-9_-]{32,128}$/
    );
    assert.match(d1.expiresAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    // 2. 相同幂等键 + 相同内容重放，返回完全相同 URL 与原 expiresAt（不延长有效期）
    const r1Replay = await authRoute.POST(
      makeBotReq("/api/bot/v1/authorizations", {
        method: "POST",
        idempotencyKey: idem1,
        body: { state: state1 },
      })
    );
    assert.equal(r1Replay.status, 201);
    assert.deepEqual(await r1Replay.json(), d1);

    // 3. 复用幂等键但内容不同 → 409 IDEMPOTENCY_CONFLICT
    const r1Conflict = await authRoute.POST(
      makeBotReq("/api/bot/v1/authorizations", {
        method: "POST",
        idempotencyKey: idem1,
        body: { state: hex64("different-state") },
      })
    );
    assert.equal(r1Conflict.status, 409);
    assert.equal((await r1Conflict.json()).error.code, "IDEMPOTENCY_CONFLICT");

    // 4. 轮询鉴权、未知 state 与未授权时的 pending 状态
    const pollUnauth = await pollRoute.GET(
      makeBotReq(`/api/bot/v1/authorizations/${state1}`, { secret: "bad" }),
      { params: Promise.resolve({ state: state1 }) }
    );
    assert.equal(pollUnauth.status, 401);
    assert.equal((await pollUnauth.json()).error.code, "BOT_UNAUTHORIZED");

    const pollMissing = await pollRoute.GET(
      makeBotReq(`/api/bot/v1/authorizations/${hex64("no-such-state")}`),
      { params: Promise.resolve({ state: hex64("no-such-state") }) }
    );
    assert.equal(pollMissing.status, 404);
    assert.equal((await pollMissing.json()).error.code, "AUTH_NOT_FOUND");

    const pollPending = await pollRoute.GET(
      makeBotReq(`/api/bot/v1/authorizations/${state1}`),
      { params: Promise.resolve({ state: state1 }) }
    );
    assert.equal(pollPending.status, 200);
    assert.equal(pollPending.headers.get("cache-control"), "no-store");
    assert.deepEqual(await pollPending.json(), {
      status: "pending",
      expiresAt: d1.expiresAt,
    });

    // 5. GET 查询票据只读，不消耗票据；CSRF 绑定用户和票据
    const ticket1 = d1.authorizationUrl.split("/").pop()!;
    const recBefore = getAuthorizationRequestByTicket(ticket1, db)!;
    assert.equal(recBefore.status, "pending");
    const recAgain = getAuthorizationRequestByTicket(ticket1, db)!;
    assert.equal(recAgain.status, "pending");

    const csrfHost = computeAuthCsrfToken(hostUser.id, recBefore.ticketHash, db);
    assert.equal(
      verifyAuthCsrfToken(hostUser.id, recBefore.ticketHash, csrfHost, db),
      true
    );
    assert.equal(
      verifyAuthCsrfToken(guestUser.id, recBefore.ticketHash, csrfHost, db),
      false
    );

    // 6. 用户在授权页同意授权（不返回令牌给浏览器，数据库也不落盘明文令牌）
    const approve1 = approveAuthorizationRequest(ticket1, hostUser, db);
    assert.equal(approve1.ok, true);
    assert.equal(approve1.status, "approved");

    // 已使用票据不能再次同意
    const approveAgain = approveAuthorizationRequest(ticket1, hostUser, db);
    assert.equal(approveAgain.ok, false);
    assert.equal(approveAgain.httpStatus, 409);

    // 7. 机器人并发轮询：仅一次返回 approved + accessToken，另一次返回 consumed
    const [pA, pB] = await Promise.all([
      pollRoute.GET(makeBotReq(`/api/bot/v1/authorizations/${state1}`), {
        params: Promise.resolve({ state: state1 }),
      }),
      pollRoute.GET(makeBotReq(`/api/bot/v1/authorizations/${state1}`), {
        params: Promise.resolve({ state: state1 }),
      }),
    ]);
    assert.equal(pA.status, 200);
    assert.equal(pB.status, 200);
    const bodyA = await pA.json();
    const bodyB = await pB.json();
    const statuses = [bodyA.status, bodyB.status].sort();
    assert.deepEqual(statuses, ["approved", "consumed"]);
    const claimed = bodyA.status === "approved" ? bodyA : bodyB;
    assert.equal(claimed.userId, hostUserId);
    const me = await import("../app/api/bot/v1/me/route");
    const identity = await me.GET(makeBotReq("/api/bot/v1/me", { token: claimed.accessToken }));
    assert.deepEqual(await identity.json(), { userId: hostUserId });
    assert.match(claimed.accessToken, /^[A-Za-z0-9._~-]{32,1024}$/);
    assert.match(
      claimed.expiresAt,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
    );
    hostToken = claimed.accessToken;

    // 再次轮询始终返回 consumed，不再重发令牌
    const pollAfterClaim = await pollRoute.GET(
      makeBotReq(`/api/bot/v1/authorizations/${state1}`),
      { params: Promise.resolve({ state: state1 }) }
    );
    assert.equal(pollAfterClaim.status, 200);
    assert.deepEqual(await pollAfterClaim.json(), { status: "consumed" });

    // 8. 拒绝票据后轮询返回 rejected，且不能再同意
    const stateRej = hex64("login-rej");
    const rRej = await authRoute.POST(
      makeBotReq("/api/bot/v1/authorizations", {
        method: "POST",
        idempotencyKey: hex64("idem-rej"),
        body: { state: stateRej },
      })
    );
    const ticketRej = (await rRej.json()).authorizationUrl.split("/").pop()!;
    const rejRes = rejectAuthorizationRequest(ticketRej, guestUser, db);
    assert.equal(rejRes.ok, true);
    assert.equal(rejRes.status, "rejected");

    const pollRej = await pollRoute.GET(
      makeBotReq(`/api/bot/v1/authorizations/${stateRej}`),
      { params: Promise.resolve({ state: stateRej }) }
    );
    assert.equal(pollRej.status, 200);
    assert.deepEqual(await pollRej.json(), { status: "rejected" });

    const approveAfterRej = approveAuthorizationRequest(ticketRej, guestUser, db);
    assert.equal(approveAfterRej.ok, false);

    // 9. 过期的待授权请求轮询返回 expired
    const stateExp = hex64("login-exp");
    const rExp = await authRoute.POST(
      makeBotReq("/api/bot/v1/authorizations", {
        method: "POST",
        idempotencyKey: hex64("idem-exp"),
        body: { state: stateExp },
      })
    );
    assert.equal(rExp.status, 201);
    db.prepare(
      "UPDATE bot_auth_requests SET expires_at = ? WHERE state = ?"
    ).run("2020-01-01T00:00:00.000Z", stateExp);

    const pollExp = await pollRoute.GET(
      makeBotReq(`/api/bot/v1/authorizations/${stateExp}`),
      { params: Promise.resolve({ state: stateExp }) }
    );
    assert.equal(pollExp.status, 200);
    assert.deepEqual(await pollExp.json(), { status: "expired" });

    // 10. 为小周签发正式令牌用于后续房间联调
    const stateGuest = hex64("login-guest");
    const rGuest = await authRoute.POST(
      makeBotReq("/api/bot/v1/authorizations", {
        method: "POST",
        idempotencyKey: hex64("idem-guest"),
        body: { state: stateGuest },
      })
    );
    const ticketGuest = (await rGuest.json()).authorizationUrl.split("/").pop()!;
    assert.equal(approveAuthorizationRequest(ticketGuest, guestUser, db).ok, true);

    const pollGuest = await pollRoute.GET(
      makeBotReq(`/api/bot/v1/authorizations/${stateGuest}`),
      { params: Promise.resolve({ state: stateGuest }) }
    );
    const guestClaim = await pollGuest.json();
    assert.equal(guestClaim.status, "approved");
    guestToken = guestClaim.accessToken;
    assert.ok(guestToken);
  });

  it("房间全流程：建房、幂等重放、查房不入房、加入带个人缺省、非房主禁改区、全员就绪自动抽区、并发抽店乐观锁、换一家与重抽大区、大区变更使旧版本失效、解绑撤销令牌", async () => {
    const roomsRoute = await import("../app/api/bot/v1/rooms/route");
    const roomDetailRoute = await import("../app/api/bot/v1/rooms/[code]/route");
    const joinRoute = await import("../app/api/bot/v1/rooms/[code]/join/route");
    const memberRoute = await import("../app/api/bot/v1/rooms/[code]/member/route");
    const groupsRoute = await import("../app/api/bot/v1/rooms/[code]/groups/route");
    const drawRoute = await import("../app/api/bot/v1/rooms/[code]/draw/route");
    const revokeRoute = await import("../app/api/bot/v1/revoke/route");
    const { bumpActiveRoomVersions } = await import("./queries");
    const { subscribeRoomUpdate } = await import("./room-events");
    const { getDb } = await import("./db");

    // 1. 建房 + 相同幂等键重放不重复建房
    const createKey = hex64("create-room-1");
    const c1 = await roomsRoute.POST(
      makeBotReq("/api/bot/v1/rooms", {
        method: "POST",
        token: hostToken,
        idempotencyKey: createKey,
        body: {},
      })
    );
    assert.equal(c1.status, 201);
    const created1 = await c1.json();
    const roomCode: string = created1.room.code;
    assert.match(roomCode, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
    assert.equal(created1.room.version, 1);
    assert.equal(created1.room.status, "open");
    assert.equal(created1.room.hostUsername, "小林");
    assert.deepEqual(created1.room.viewer, {
      canManage: true,
      joined: true,
      ready: false,
    });
    // 摘要验证：想吃最多前 2 项、带拉黑计数、无 drawnIds
    assert.equal(created1.room.members.length, 1);
    assert.ok(created1.room.roomId.startsWith(created1.room.code + ":"));
    assert.deepEqual(created1.room.members[0], {
      userId: hostUserId,
      username: "小林",
      region: "上海",
      isHost: true,
      ready: false,
      likes: ["面食", "日料"],
      dislikes: [],
      blacklistCount: 1,
      noExplore: false,
    });
    assert.equal("drawnIds" in created1.room.drawState, false);
    assert.equal(created1.room.resultRestaurant, null);
    const snapshots = await import("../app/api/bot/v1/events/rooms/[roomId]/route");
    const context = { params: Promise.resolve({ roomId: created1.room.roomId }) };
    assert.equal((await snapshots.GET(makeBotReq("/", { secret: null }), context)).status, 401);
    const snapshot = await (await snapshots.GET(makeBotReq("/"), context)).json();
    assert.equal(snapshot.room.viewer.canManage, false);
    assert.equal(snapshot.room.members[0].userId, hostUserId);
    assert.equal(created1.room.resultReason, null);

    const c1Replay = await roomsRoute.POST(
      makeBotReq("/api/bot/v1/rooms", {
        method: "POST",
        token: hostToken,
        idempotencyKey: createKey,
        body: {},
      })
    );
    assert.equal(c1Replay.status, 201);
    assert.equal((await c1Replay.json()).room.code, roomCode);

    // 监听网页房间 SSE 同步事件
    let sseNotifications = 0;
    const unsub = subscribeRoomUpdate(roomCode, () => {
      sseNotifications++;
    });

    // 2. 小周查房：只读，不隐式入房
    const g1 = await roomDetailRoute.GET(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}`, { token: guestToken }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(g1.status, 200);
    const guestView = (await g1.json()).room;
    assert.equal(guestView.members.length, 1);
    assert.deepEqual(guestView.viewer, {
      canManage: false,
      joined: false,
      ready: false,
    });

    // 3. 非成员调用 PATCH /member → 403 NOT_MEMBER
    const notMemberRes = await memberRoute.PATCH(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}/member`, {
        method: "PATCH",
        token: guestToken,
        idempotencyKey: hex64("not-member-1"),
        body: { version: 1, ready: true },
      }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(notMemberRes.status, 403);
    assert.equal((await notMemberRes.json()).error.code, "NOT_MEMBER");

    // 4. 小周加入并就绪：带入个人缺省值，region '未设置' 映射为 ""
    const j1 = await joinRoute.POST(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}/join`, {
        method: "POST",
        token: guestToken,
        idempotencyKey: hex64("guest-join-1"),
        body: { version: 1, ready: true },
      }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(j1.status, 200);
    const afterJoin = (await j1.json()).room;
    assert.equal(afterJoin.version, 2);
    assert.equal(afterJoin.members.length, 2);
    assert.equal(afterJoin.drawState.lockedGroupId, null);
    assert.deepEqual(afterJoin.members[1], {
      userId: guestUserId,
      username: "小周",
      region: "",
      isHost: false,
      ready: true,
      likes: [],
      dislikes: ["辣"],
      blacklistCount: 0,
      noExplore: true,
    });
    assert.ok(sseNotifications >= 1);

    // 5. 非房主修改大区 → 403 FORBIDDEN
    const forbiddenGroups = await groupsRoute.PUT(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}/groups`, {
        method: "PUT",
        token: guestToken,
        idempotencyKey: hex64("guest-groups-1"),
        body: { version: 2, groupIds: ["g-campus"] },
      }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(forbiddenGroups.status, 403);
    assert.equal((await forbiddenGroups.json()).error.code, "FORBIDDEN");

    // 6. 无效大区 ID → 400 INVALID_GROUPS
    const badGroups = await groupsRoute.PUT(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}/groups`, {
        method: "PUT",
        token: hostToken,
        idempotencyKey: hex64("bad-groups-1"),
        body: { version: 2, groupIds: ["g-nonexistent"] },
      }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(badGroups.status, 400);
    assert.equal((await badGroups.json()).error.code, "INVALID_GROUPS");

    // 7. 房主用旧版本改大区 → 409 STALE_VERSION
    const staleGroups = await groupsRoute.PUT(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}/groups`, {
        method: "PUT",
        token: hostToken,
        idempotencyKey: hex64("stale-groups-1"),
        body: { version: 1, groupIds: ["g-campus", "g-jiashi"] },
      }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(staleGroups.status, 409);
    assert.equal((await staleGroups.json()).error.code, "STALE_VERSION");

    // 8. 房主用正确版本改大区
    const okGroups = await groupsRoute.PUT(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}/groups`, {
        method: "PUT",
        token: hostToken,
        idempotencyKey: hex64("ok-groups-1"),
        body: { version: 2, groupIds: ["g-campus", "g-jiashi"] },
      }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(okGroups.status, 200);
    const afterGroups = (await okGroups.json()).room;
    assert.equal(afterGroups.version, 3);
    assert.deepEqual(afterGroups.groupIds, ["g-campus", "g-jiashi"]);

    // 9. 多人未全员就绪时手动抽大区 → 409 NOT_READY
    const notReadyDraw = await drawRoute.POST(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}/draw`, {
        method: "POST",
        token: hostToken,
        idempotencyKey: hex64("draw-not-ready"),
        body: { version: 3, stage: "group", redraw: false },
      }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(notReadyDraw.status, 409);
    assert.equal((await notReadyDraw.json()).error.code, "NOT_READY");

    // 10. 房主就绪 → 全员就绪自动触发一次抽大区（若命中周四彩蛋则直接进入 drawn）
    const hostReady = await memberRoute.PATCH(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}/member`, {
        method: "PATCH",
        token: hostToken,
        idempotencyKey: hex64("host-ready-1"),
        body: { version: 3, ready: true },
      }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(hostReady.status, 200);
    let currRoom = (await hostReady.json()).room;
    assert.ok(currRoom.version >= 4);
    assert.ok(
      currRoom.drawState.lockedGroupId !== null || currRoom.status === "drawn"
    );

    // 若不是彩蛋已 drawn，先验证锁区后不能改大区，再验证两个并发抽店请求只成功一次
    if (currRoom.status === "open") {
      const groupsAfterLock = await groupsRoute.PUT(
        makeBotReq(`/api/bot/v1/rooms/${roomCode}/groups`, {
          method: "PUT",
          token: hostToken,
          idempotencyKey: hex64("groups-after-lock"),
          body: { version: currRoom.version, groupIds: ["g-campus"] },
        }),
        { params: Promise.resolve({ code: roomCode }) }
      );
      assert.equal(groupsAfterLock.status, 409);
      assert.equal((await groupsAfterLock.json()).error.code, "INVALID_STAGE");

      // 两个请求使用相同版本号并发抽店：仅成功一次，另一次返回 409 STALE_VERSION
      const vBeforeDraw = currRoom.version;
      const [dA, dB] = await Promise.all([
        drawRoute.POST(
          makeBotReq(`/api/bot/v1/rooms/${roomCode}/draw`, {
            method: "POST",
            token: hostToken,
            idempotencyKey: hex64("concurrent-draw-A"),
            body: { version: vBeforeDraw, stage: "place", redraw: false },
          }),
          { params: Promise.resolve({ code: roomCode }) }
        ),
        drawRoute.POST(
          makeBotReq(`/api/bot/v1/rooms/${roomCode}/draw`, {
            method: "POST",
            token: hostToken,
            idempotencyKey: hex64("concurrent-draw-B"),
            body: { version: vBeforeDraw, stage: "place", redraw: false },
          }),
          { params: Promise.resolve({ code: roomCode }) }
        ),
      ]);
      const statuses = [dA.status, dB.status].sort();
      assert.deepEqual(statuses, [200, 409]);
      const okResp = dA.status === 200 ? dA : dB;
      const failResp = dA.status === 409 ? dA : dB;
      assert.equal((await failResp.json()).error.code, "STALE_VERSION");
      currRoom = (await okResp.json()).room;
    }

    assert.equal(currRoom.status, "drawn");
    assert.ok(currRoom.resultRestaurant);
    assert.equal(typeof currRoom.resultRestaurant.name, "string");
    assert.equal(typeof currRoom.resultRestaurant.zoneName, "string");

    // 11. 已开奖后不能再加入或切换就绪 → 409 INVALID_STAGE
    const memberAfterDraw = await memberRoute.PATCH(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}/member`, {
        method: "PATCH",
        token: guestToken,
        idempotencyKey: hex64("member-after-draw"),
        body: { version: currRoom.version, ready: false },
      }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(memberAfterDraw.status, 409);
    assert.equal((await memberAfterDraw.json()).error.code, "INVALID_STAGE");

    // 12. 换一家 (stage=place, redraw=true)
    const redrawPlace = await drawRoute.POST(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}/draw`, {
        method: "POST",
        token: hostToken,
        idempotencyKey: hex64("redraw-place-1"),
        body: { version: currRoom.version, stage: "place", redraw: true },
      }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(redrawPlace.status, 200);
    currRoom = (await redrawPlace.json()).room;
    assert.equal(currRoom.status, "drawn");

    // 13. 大区列表变化使旧版本失效
    const versionBeforeZoneBump = currRoom.version;
    bumpActiveRoomVersions();
    const staleAfterZoneBump = await drawRoute.POST(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}/draw`, {
        method: "POST",
        token: hostToken,
        idempotencyKey: hex64("draw-after-zone-bump"),
        body: { version: versionBeforeZoneBump, stage: "group", redraw: false },
      }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(staleAfterZoneBump.status, 409);
    assert.equal((await staleAfterZoneBump.json()).error.code, "STALE_VERSION");

    // 14. 自动开奖无候选时：保留就绪状态，返回 422 NO_CANDIDATES，并允许房主改区后继续
    const db = getDb();
    const emptyZoneId = "g-empty-zone-test";
    db.prepare(
      "INSERT INTO zones (id, name, description, sort_order, default_selected, created_at) VALUES (?, '空测试区', '', 999, 0, ?)"
    ).run(emptyZoneId, new Date().toISOString());

    const emptyRoomRes = await roomsRoute.POST(
      makeBotReq("/api/bot/v1/rooms", {
        method: "POST",
        token: hostToken,
        idempotencyKey: hex64("create-empty-room"),
        body: {},
      })
    );
    const emptyCode = (await emptyRoomRes.json()).room.code;

    const setEmptyZone = await groupsRoute.PUT(
      makeBotReq(`/api/bot/v1/rooms/${emptyCode}/groups`, {
        method: "PUT",
        token: hostToken,
        idempotencyKey: hex64("set-empty-zone"),
        body: { version: 1, groupIds: [emptyZoneId] },
      }),
      { params: Promise.resolve({ code: emptyCode }) }
    );
    assert.equal(setEmptyZone.status, 200);

    const hostReadyEmpty = await memberRoute.PATCH(
      makeBotReq(`/api/bot/v1/rooms/${emptyCode}/member`, {
        method: "PATCH",
        token: hostToken,
        idempotencyKey: hex64("host-ready-empty"),
        body: { version: 2, ready: true },
      }),
      { params: Promise.resolve({ code: emptyCode }) }
    );
    assert.equal(hostReadyEmpty.status, 200);

    const guestJoinEmpty = await joinRoute.POST(
      makeBotReq(`/api/bot/v1/rooms/${emptyCode}/join`, {
        method: "POST",
        token: guestToken,
        idempotencyKey: hex64("guest-join-empty"),
        body: { version: 3, ready: true },
      }),
      { params: Promise.resolve({ code: emptyCode }) }
    );
    assert.equal(guestJoinEmpty.status, 422);
    assert.equal((await guestJoinEmpty.json()).error.code, "NO_CANDIDATES");

    // 确认小周的已就绪状态被保留，且房主重新选区后立即自动抽区成功
    const emptyAfterNoCand = (
      await (
        await roomDetailRoute.GET(
          makeBotReq(`/api/bot/v1/rooms/${emptyCode}`, { token: hostToken }),
          { params: Promise.resolve({ code: emptyCode }) }
        )
      ).json()
    ).room;
    assert.equal(emptyAfterNoCand.members.length, 2);
    assert.equal(emptyAfterNoCand.members.every((m: { ready: boolean }) => m.ready), true);

    const recoverGroups = await groupsRoute.PUT(
      makeBotReq(`/api/bot/v1/rooms/${emptyCode}/groups`, {
        method: "PUT",
        token: hostToken,
        idempotencyKey: hex64("recover-empty-groups"),
        body: { version: emptyAfterNoCand.version, groupIds: ["g-campus"] },
      }),
      { params: Promise.resolve({ code: emptyCode }) }
    );
    assert.equal(recoverGroups.status, 200);
    const recovered = (await recoverGroups.json()).room;
    assert.ok(
      recovered.drawState.lockedGroupId === "g-campus" ||
        recovered.status === "drawn"
    );

    // 15. 解绑（POST /revoke）并确认旧令牌立即失效
    const rev = await revokeRoute.POST(
      makeBotReq("/api/bot/v1/revoke", {
        method: "POST",
        token: guestToken,
        idempotencyKey: hex64("revoke-guest-1"),
        body: {},
      })
    );
    assert.equal(rev.status, 200);
    assert.deepEqual(await rev.json(), { ok: true });

    const afterRevoke = await roomDetailRoute.GET(
      makeBotReq(`/api/bot/v1/rooms/${roomCode}`, { token: guestToken }),
      { params: Promise.resolve({ code: roomCode }) }
    );
    assert.equal(afterRevoke.status, 401);
    assert.equal((await afterRevoke.json()).error.code, "TOKEN_INVALID");

    // 清理测试空区并保持 adminUserId 可用断言
    assert.ok(adminUserId);
    unsub();
  });
});
