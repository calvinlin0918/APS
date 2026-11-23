import Database from 'better-sqlite3';
import { SRC_PARTS_DB, SRC_CRAFT_DB } from '../config.js';

/** 只读打开源库；不产生写锁，不影响源系统运行
 *  注意：Windows + 中文路径下 sqlite URI 会报 "directory does not exist"，
 *  必须用普通路径 + readonly 选项。 */
function openRO(file, label) {
  try {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    db.pragma('busy_timeout = 3000');
    return db;
  } catch (e) {
    throw new Error(`无法只读打开${label}库：${file}（${e.message}）`);
  }
}

function assertTables(db, tables, label) {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  const have = new Set(rows.map((r) => r.name));
  const miss = tables.filter((t) => !have.has(t));
  if (miss.length) throw new Error(`${label}缺少表：${miss.join(', ')}`);
}

let partsDb = null;
let craftDb = null;

export function parts() {
  if (!partsDb) {
    partsDb = openRO(SRC_PARTS_DB, '零件管理');
    assertTables(partsDb, ['order_item', 'part', 'machine', 'report'], '零件管理系统');
  }
  return partsDb;
}

export function craft() {
  if (!craftDb) {
    craftDb = openRO(SRC_CRAFT_DB, '工艺电子册');
    assertTables(craftDb, ['parts', 'operations'], '工艺电子册');
  }
  return craftDb;
}

export function resetConnections() {
  partsDb?.close();
  craftDb?.close();
  partsDb = null;
  craftDb = null;
}

export const sourceInfo = () => ({ parts: SRC_PARTS_DB, craft: SRC_CRAFT_DB });
