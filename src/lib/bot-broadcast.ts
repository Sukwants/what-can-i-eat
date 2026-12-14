import type { DatabaseSync } from "node:sqlite";

export function initBotBroadcast(db: DatabaseSync) {
  // Count accepted inserts from both broadcast paths, never the client-supplied combo.
  db.exec(`
    CREATE INDEX IF NOT EXISTS broadcasts_room ON broadcasts(room_code);
    CREATE TABLE IF NOT EXISTS bot_broadcast_counts (
      code TEXT PRIMARY KEY REFERENCES rooms(code) ON DELETE CASCADE,
      total INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO bot_broadcast_counts(code, total)
      SELECT room_code, count(*) FROM broadcasts GROUP BY room_code;
    CREATE TRIGGER IF NOT EXISTS bot_broadcast_threshold AFTER INSERT ON broadcasts
    BEGIN
      INSERT INTO bot_broadcast_counts(code, total) VALUES(NEW.room_code, 1)
      ON CONFLICT(code) DO UPDATE SET total = total + 1;
      INSERT INTO bot_events(type, room_id, code, version)
        SELECT 'room.broadcast', r.code || ':' || r.created_at, r.code, r.version
        FROM rooms r JOIN bot_broadcast_counts c ON r.code = c.code
        WHERE r.code = NEW.room_code AND r.status = 'open' AND c.total = 10;
    END;
  `);
}
