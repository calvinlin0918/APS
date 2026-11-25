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
ensureColumn('aps_pool', 'due_date', 'TEXT');
ensureColumn('aps_promise', 'due_date', 'TEXT');
ensureColumn('aps_promise', 'late_days', 'INTEGER');

// 订单池按「订单号 + PO 款号」唯一，支持增量 upsert 且不冲掉挂起状态
try {
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_pool_order_po ON aps_pool(order_no, po_no)');
} catch (e) {
  console.warn('[db] 订单池唯一索引创建失败（可能已有重复行）：', e.message);
}

const insSetting = db.prepare('INSERT OR IGNORE INTO aps_setting(k, v) VALUES (?, ?)');
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insSetting.run(k, v);

export const settings = () => {
  const rows = db.prepare('SELECT k, v FROM aps_setting').all();
  return Object.fromEntries(rows.map((r) => [r.k, r.v]));
};
