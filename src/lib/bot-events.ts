import type { DatabaseSync } from "node:sqlite";

// The trigger runs in the writer's transaction, including web, bot and bulk expiry updates.
export function initBotEvents(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      room_id TEXT NOT NULL,
      code TEXT NOT NULL,
      version INTEGER NOT NULL,
      created_ms INTEGER NOT NULL DEFAULT (round(unixepoch('subsec') * 1000))
    );
    CREATE INDEX IF NOT EXISTS bot_events_room ON bot_events(room_id, version);
    CREATE INDEX IF NOT EXISTS bot_events_time ON bot_events(created_ms);
    CREATE TRIGGER IF NOT EXISTS bot_room_version AFTER UPDATE OF version ON rooms
    WHEN NEW.version > OLD.version BEGIN
      INSERT INTO bot_events(type, room_id, code, version)
      VALUES (CASE
        WHEN NEW.status = 'closed' THEN 'room.closed'
        WHEN NEW.draw_count > OLD.draw_count THEN 'room.restaurant_drawn'
        ELSE 'room.updated' END,
        NEW.code || ':' || NEW.created_at, NEW.code, NEW.version);
    END;
    CREATE TRIGGER IF NOT EXISTS bot_room_removed AFTER DELETE ON rooms BEGIN
      INSERT INTO bot_events(type, room_id, code, version)
      VALUES ('room.closed', OLD.code || ':' || OLD.created_at, OLD.code, OLD.version + 1);
    END;
  `);
}
