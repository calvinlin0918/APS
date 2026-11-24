import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { APS_DB, DATA_DIR, DEFAULT_SETTINGS } from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

fs.mkdirSync(DATA_DIR, { recursive: true });
export const db = new Database(APS_DB);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

// 轻量迁移：补齐后加的列
function ensureColumn(table, col, type) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
}
for (const [col, type] of [['status', 'TEXT'], ['on_time', 'TEXT'], ['order_qty', 'INTEGER'], ['good_qty', 'INTEGER'], ['progress_pct', 'REAL']]) {
  ensureColumn('aps_machine', col, type);
}

const insSetting = db.prepare('INSERT OR IGNORE INTO aps_setting(k, v) VALUES (?, ?)');
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insSetting.run(k, v);

export const settings = () => {
  const rows = db.prepare('SELECT k, v FROM aps_setting').all();
  return Object.fromEntries(rows.map((r) => [r.k, r.v]));
};
