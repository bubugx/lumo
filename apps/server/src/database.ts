import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { retireOfficePlugin } from "./retired-plugins.ts";
export function database(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  try {
    // shortcut: synchronous lock waits block this worker for up to 1s; use a DB worker for sustained contention.
    db.exec("PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON");
    const deadline = performance.now() + 1000;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (;;) {
      try {
        db.exec("PRAGMA journal_mode=WAL");
        break;
      } catch (error) {
        // SQLite can bypass busy_timeout for the initial journal lock upgrade.
        if (
          !(error instanceof Error) ||
          !("errcode" in error) ||
          ![5, 6].includes(Number(error.errcode) & 255) ||
          performance.now() >= deadline
        )
          throw error;
        Atomics.wait(pause, 0, 0, 10);
      }
    }
    db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'publisher',created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS plugins(id TEXT PRIMARY KEY,package_name TEXT UNIQUE NOT NULL,owner TEXT NOT NULL REFERENCES users(id),official INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'pending',created INTEGER NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS releases(plugin_id TEXT NOT NULL REFERENCES plugins(id),version TEXT NOT NULL,manifest TEXT NOT NULL,tarball TEXT NOT NULL,integrity TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',notes TEXT NOT NULL DEFAULT '',created INTEGER NOT NULL,PRIMARY KEY(plugin_id,version));
    CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL,target TEXT NOT NULL,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,desktop_hash TEXT NOT NULL,mobile_hash TEXT NOT NULL,expires INTEGER NOT NULL,paired INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS daily_sketches(day TEXT NOT NULL,platform TEXT NOT NULL,registers BLOB NOT NULL,PRIMARY KEY(day,platform));
    CREATE TABLE IF NOT EXISTS daily_stats(day TEXT NOT NULL,metric TEXT NOT NULL,platform TEXT NOT NULL,value INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(day,metric,platform));
    CREATE TABLE IF NOT EXISTS plugin_daily_stats(day TEXT NOT NULL,plugin TEXT NOT NULL,platform TEXT NOT NULL,opens INTEGER NOT NULL DEFAULT 0,tool_completed INTEGER NOT NULL DEFAULT 0,tool_failed INTEGER NOT NULL DEFAULT 0,last_used_at INTEGER NOT NULL,PRIMARY KEY(day,plugin,platform));
    CREATE TABLE IF NOT EXISTS plugin_daily_sketches(day TEXT NOT NULL,plugin TEXT NOT NULL,platform TEXT NOT NULL,registers BLOB NOT NULL,PRIMARY KEY(day,plugin,platform));
    CREATE TABLE IF NOT EXISTS telemetry_receipts(hash TEXT PRIMARY KEY,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS conversation_shares(id TEXT PRIMARY KEY,owner TEXT NOT NULL,request_id TEXT NOT NULL,title TEXT NOT NULL,content TEXT NOT NULL,bytes INTEGER NOT NULL,message_count INTEGER NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,closed INTEGER NOT NULL DEFAULT 0,UNIQUE(owner,request_id));
    CREATE TABLE IF NOT EXISTS share_receipts(owner TEXT NOT NULL,request_id TEXT NOT NULL,network TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(owner,request_id));
    CREATE TABLE IF NOT EXISTS share_daily(day TEXT NOT NULL,metric TEXT NOT NULL,value INTEGER NOT NULL,PRIMARY KEY(day,metric));
    CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS audit_created ON audit(created);
    CREATE INDEX IF NOT EXISTS telemetry_receipts_created ON telemetry_receipts(created);
    CREATE INDEX IF NOT EXISTS conversation_shares_expires ON conversation_shares(expires);
    CREATE INDEX IF NOT EXISTS share_receipts_created ON share_receipts(created);
    CREATE INDEX IF NOT EXISTS share_receipts_owner ON share_receipts(owner,created);
    CREATE INDEX IF NOT EXISTS share_receipts_network ON share_receipts(network,created);
    CREATE INDEX IF NOT EXISTS releases_latest ON releases(plugin_id,created DESC);`);
    // Preserve release notes while adding a separate moderation decision to old databases.
    const releaseColumns = new Set(
      db
        .prepare("PRAGMA table_info(releases)")
        .all()
        .map((column) => column.name),
    );
    if (!releaseColumns.has("review_notes"))
      db.exec("ALTER TABLE releases ADD COLUMN review_notes TEXT NOT NULL DEFAULT ''");
    if (!releaseColumns.has("reviewed_at"))
      db.exec("ALTER TABLE releases ADD COLUMN reviewed_at INTEGER");
    if (!releaseColumns.has("icon_data")) db.exec("ALTER TABLE releases ADD COLUMN icon_data TEXT");
    retireOfficePlugin(db);
    db.exec("COMMIT");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
