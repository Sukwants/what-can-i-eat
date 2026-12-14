import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { initBotEvents } from "./bot-events";
import { initBotBroadcast } from "./bot-broadcast";

test("only the tenth successful broadcast per room triggers a group invitation", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`PRAGMA foreign_keys = ON;
    CREATE TABLE rooms (code TEXT PRIMARY KEY, created_at TEXT, version INTEGER, status TEXT, draw_count INTEGER);
    CREATE TABLE broadcasts (room_code TEXT REFERENCES rooms(code) ON DELETE CASCADE);
    INSERT INTO rooms VALUES ('AB23', 't', 1, 'open', 0);`);
  initBotEvents(db);
  const click = db.prepare("INSERT INTO broadcasts VALUES ('AB23')");
  const events = () =>
    db
      .prepare("SELECT room_id FROM bot_events WHERE type='room.broadcast'")
      .all();
  for (let n = 0; n < 9; n++) click.run();
  initBotBroadcast(db);
  db.exec("BEGIN");
  click.run();
  db.exec("ROLLBACK");
  assert.equal(events().length, 0);
  click.run();
  assert.equal(events().length, 1);
  initBotBroadcast(db);
  for (let n = 0; n < 20; n++) click.run();
  assert.equal(events().length, 1);
  db.exec(
    "DELETE FROM rooms; INSERT INTO rooms VALUES ('AB23','t2',1,'open',0)",
  );
  for (let n = 0; n < 10; n++) click.run();
  assert.deepEqual(
    events().map((r) => r.room_id),
    ["AB23:t", "AB23:t2"],
  );
  db.close();
});
