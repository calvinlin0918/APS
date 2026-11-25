import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

// 受控资料库根目录：<root>/<负责人>/<年>/<年月>/<订单号>/
export const DOSSIER_ROOT = process.env.DOSSIER_ROOT
  || 'F:/理信资料库/08文件受控中心/生产资料（受控）';

const PY = process.env.PY_BIN
  || 'C:/Users/Administrator/.workbuddy/binaries/python/envs/default/Scripts/python.exe';

/** TX261010P -> { yy: 26, mm: 10 } */
export function parseOrderPeriod(orderNo) {
  const m = String(orderNo || '').match(/^[A-Za-z]{2}(\d{2})(\d{2})/);
  if (!m) return null;
  return { yy: Number(m[1]), mm: Number(m[2]) };
}

/** 按目录规则定位订单文件夹（负责人未知时遍历一层负责人目录） */
export function findOrderDir(orderNo) {
  const per = parseOrderPeriod(orderNo);
  if (!per) return null;
  const year = 2000 + per.yy;
  const ym = `${year}${String(per.mm).padStart(2, '0')}`;
  if (!fs.existsSync(DOSSIER_ROOT)) return null;
  for (const owner of fs.readdirSync(DOSSIER_ROOT)) {
    const dir = path.join(DOSSIER_ROOT, owner, String(year), ym, orderNo);
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir;
  }
  return null;
}

/** 用 Python 读生产单（xlsx）里的表头信息，避免在 Node 里解析 xlsx */
const PY_SCRIPT_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'due_extract.py');

export async function readOrderDue(orderNo) {
  const dir = findOrderDir(orderNo);
  if (!dir) return { order_no: orderNo, found: false, reason: '未找到订单文件夹' };
  try {
    const { stdout } = await execFileAsync(PY, [PY_SCRIPT_FILE, dir], { timeout: 30000 });
    const info = JSON.parse(stdout.trim());
    const parts = (info.parts || []).filter((p) => p.part_no7);
    const dated = parts.filter((p) => p.due_date);
    let orderLevel = null;
    if (!dated.length && info.order_due_raw) {
      const yr = Number(String(info.order_date || '2026').slice(0, 4));
      // 订单级兜底：优先取"提货/出货/交期"语义的日期，排除"预约"
      const raw = String(info.order_due_raw);
      const cands = [];
      for (const mm of raw.matchAll(/(\d{1,2})月(\d{1,2})日/g)) {
        const ctx = raw.slice(Math.max(0, mm.index - 10), mm.index + 12);
        const kind = /提货|出货|交货|交期|发货/.test(ctx) ? 'ship' : (/预约/.test(ctx) ? 'book' : 'other');
        cands.push({ date: `${yr}-${String(mm[1]).padStart(2, '0')}-${String(mm[2]).padStart(2, '0')}`, kind });
      }
      const ships = cands.filter((c) => c.kind === 'ship').map((c) => c.date).sort();
      orderLevel = ships.length ? ships[0] : (cands.length ? cands.sort((a, b) => a.date.localeCompare(b.date))[0].date : null);
    }
    return {
      order_no: orderNo,
      found: true,
      dir,
      file: info.file,
      order_date: info.order_date,
      order_due_raw: info.order_due_raw,
      parts,
      parts_total: parts.length,
      parts_dated: dated.length,
      due_date: dated.length ? dated.map((p) => p.due_date).sort()[0] : orderLevel,
      order_level_due: orderLevel,
      confidence: dated.length || orderLevel ? 'auto-text' : 'none',
    };
  } catch (e) {
    return { order_no: orderNo, found: true, dir, error: e.message };
  }
}

/** 批量解析（并发 3），结果写入 aps_order_due；返回统计 */
export async function resolveDues(db, orderNos, by = 'system') {
  const uniq = [...new Set(orderNos.filter(Boolean))];
  const save = db.prepare(`
    INSERT INTO aps_order_due(order_no, due_date, due_raw, confidence, source_file, dossier_dir, candidates, resolved_at, resolved_by)
    VALUES (@order_no, @due_date, @due_raw, @confidence, @source_file, @dossier_dir, @candidates, datetime('now','localtime'), @by)
    ON CONFLICT(order_no) DO UPDATE SET
      due_date=excluded.due_date, due_raw=excluded.due_raw, confidence=excluded.confidence,
      source_file=excluded.source_file, dossier_dir=excluded.dossier_dir,
      candidates=excluded.candidates, resolved_at=excluded.resolved_at, resolved_by=excluded.resolved_by
  `);

  let ok = 0, noDir = 0, noDue = 0;
  const queue = [...uniq];
  const worker = async () => {
    while (queue.length) {
      const no = queue.shift();
      const r = await readOrderDue(no);
      if (!r.found) { noDir++; save.run({ order_no: no, due_date: null, due_raw: r.reason, confidence: 'none', source_file: null, dossier_dir: null, candidates: null, by }); continue; }
      if (!r.due_date) { noDue++; save.run({ order_no: no, due_date: null, due_raw: r.order_due_raw || r.error || null, confidence: 'none', source_file: r.file || null, dossier_dir: r.dir || null, candidates: JSON.stringify(r.parts || []), by }); continue; }
      ok++;
      save.run({
        order_no: no, due_date: r.due_date, due_raw: r.order_due_raw || (r.parts.find((p) => p.np_raw) || {}).np_raw || null,
        confidence: r.confidence, source_file: r.file, dossier_dir: r.dir,
        candidates: JSON.stringify(r.parts), by,
      });
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { total: uniq.length, ok, noDir, noDue };
}

/** 把已解析的交期回填到订单池 */
export function applyDuesToPool(db) {
  // 先按「订单 + 零件」取零件级交期，取不到再退回订单级
  const rows = db.prepare('SELECT order_no, candidates, due_date FROM aps_order_due').all();
  const upd = db.prepare('UPDATE aps_pool SET due_date=? WHERE order_no=? AND part_no7=?');
  let n = 0;
  db.transaction(() => {
    for (const r of rows) {
      let parts = [];
      try { parts = JSON.parse(r.candidates || '[]'); } catch { parts = []; }
      let hit = 0;
      for (const p of parts) {
        if (p.due_date) { n += upd.run(p.due_date, r.order_no, p.part_no7).changes; hit++; }
      }
      if (!hit && r.due_date) {
        n += db.prepare('UPDATE aps_pool SET due_date=? WHERE order_no=?').run(r.due_date, r.order_no).changes;
      }
    }
  })();
  return n;
}
