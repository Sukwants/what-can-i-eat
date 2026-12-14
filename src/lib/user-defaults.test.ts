import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let tmpDir = "";

describe("本轮条件个人缺省值 (Issue #8)", () => {
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "eat-defaults-test-"));
    process.env.EAT_DB_PATH = path.join(tmpDir, "eat.db");
  });

  after(async () => {
    if (tmpDir) {
      (await import("./db")).getDb().close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("未设置时返回空数组与 false，保存后建房与新加入复制缺省值且不覆盖进行中房间", async () => {
    const { getDb, generateRoomCode } = await import("./db");
    const {
      getUserRoundDefaults,
      upsertUserRoundDefaults,
      insertRoomMemberWithDefaults,
    } = await import("./user-defaults");
    const { getRoomDetail, getDefaultGroupIds } = await import("./queries");

    const db = getDb();
    const now = new Date().toISOString();
    const userA = "user-a-test";
    const userB = "user-b-test";
    db.prepare(
      "INSERT INTO users (id, username, token, role, region, created_at) VALUES (?, ?, ?, 'user', '上海', ?)"
    ).run(userA, "alice", "tok-a", now);
    db.prepare(
      "INSERT INTO users (id, username, token, role, region, created_at) VALUES (?, ?, ?, 'user', '广东', ?)"
    ).run(userB, "bob", "tok-b", now);

    // 1. 未设置时返回空数组和 false
    assert.deepEqual(getUserRoundDefaults(userA, db), {
      likes: [],
      dislikes: [],
      noExplore: false,
      excludedZoneIds: [],
      excludedRestaurantIds: [],
      excludedTags: [],
    });

    // 2. 设置个人缺省值（含所有 6 项，并验证 likes/dislikes 互斥去重）
    const saved = upsertUserRoundDefaults(
      userA,
      {
        likes: ["面食", "面食", "日料"],
        dislikes: ["面食", "辣"],
        noExplore: true,
        excludedZoneIds: ["g-wujiaochang"],
        excludedRestaurantIds: ["r-1"],
        excludedTags: ["烧烤"],
      },
      db
    );
    assert.deepEqual(saved, {
      likes: ["面食", "日料"],
      dislikes: ["辣"],
      noExplore: true,
      excludedZoneIds: ["g-wujiaochang"],
      excludedRestaurantIds: ["r-1"],
      excludedTags: ["烧烤"],
    });

    // 3. 建房时自动复制房主缺省值
    const code = generateRoomCode();
    db.prepare(
      `INSERT INTO rooms (code, host_user_id, status, draw_count, group_ids, draw_state, created_at, updated_at)
       VALUES (?, ?, 'open', 0, ?, '{}', ?, ?)`
    ).run(code, userA, JSON.stringify(getDefaultGroupIds()), now, now);
    insertRoomMemberWithDefaults(db, code, userA, now, false);

    // 4. 修改缺省值后不影响已进行的房间，但影响之后新加入的成员
    upsertUserRoundDefaults(
      userA,
      { likes: ["火锅"], dislikes: [], noExplore: false },
      db
    );
    upsertUserRoundDefaults(
      userB,
      { likes: ["清淡"], dislikes: ["辣"], noExplore: true },
      db
    );
    insertRoomMemberWithDefaults(db, code, userB, now, true);

    const detail = getRoomDetail(code)!;
    const memberA = detail.members.find((m) => m.userId === userA)!;
    const memberB = detail.members.find((m) => m.userId === userB)!;

    // A 保留建房时的旧缺省值
    assert.deepEqual(memberA.likes, ["面食", "日料"]);
    assert.deepEqual(memberA.dislikes, ["辣"]);
    assert.equal(memberA.noExplore, true);
    assert.deepEqual(memberA.excludedZoneIds, ["g-wujiaochang"]);
    assert.deepEqual(memberA.excludedRestaurantIds, ["r-1"]);
    assert.deepEqual(memberA.excludedTags, ["烧烤"]);

    // B 复制了自己的缺省值
    assert.deepEqual(memberB.likes, ["清淡"]);
    assert.deepEqual(memberB.dislikes, ["辣"]);
    assert.equal(memberB.noExplore, true);
    assert.equal(memberB.ready, true);

    // 5. 重复插入不会覆盖已有成员条件
    upsertUserRoundDefaults(userB, { likes: ["烧烤"], dislikes: [], noExplore: false }, db);
    insertRoomMemberWithDefaults(db, code, userB, now, true);
    const detailSame = getRoomDetail(code)!;
    assert.deepEqual(
      detailSame.members.find((m) => m.userId === userB)!.likes,
      ["清淡"]
    );

    // 6. 退出后重新加入按新记录处理，带入更新后的缺省值
    db.prepare("DELETE FROM room_members WHERE room_code = ? AND user_id = ?").run(
      code,
      userB
    );
    insertRoomMemberWithDefaults(db, code, userB, now, true);
    const detailRejoined = getRoomDetail(code)!;
    const memberBAfter = detailRejoined.members.find((m) => m.userId === userB)!;
    assert.deepEqual(memberBAfter.likes, ["烧烤"]);
    assert.deepEqual(memberBAfter.dislikes, []);
    assert.equal(memberBAfter.noExplore, false);
  });
});
