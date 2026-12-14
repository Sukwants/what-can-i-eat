import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { initBotEvents } from "./bot-events";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE rooms (code TEXT PRIMARY KEY, created_at TEXT, version INTEGER, status TEXT, draw_count INTEGER);
    CREATE TABLE broadcasts (room_code TEXT);
    INSERT INTO rooms VALUES ('AB23', 't', 1, 'open', 0);`);
  initBotEvents(db);
  return db;
}

test("room events commit with the mutation and roll back with it", () => {
  const db = setup();
  db.exec(`BEGIN; UPDATE rooms SET version=2; ROLLBACK;
    UPDATE rooms SET version=2;
    UPDATE rooms SET version=3, draw_count=1, status='drawn';
    UPDATE rooms SET version=4, status='closed';`);
  assert.deepEqual(
    db
      .prepare("SELECT type FROM bot_events ORDER BY id")
      .all()
      .map((r) => r.type),
    ["room.updated", "room.restaurant_drawn", "room.closed"],
  );
  db.close();
});
