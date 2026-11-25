import { db } from '../db.js';
import * as src from '../source/conn.js';
import { apiReady } from '../config.js';
import { getMachines, getOrderDues } from '../source/api.js';
import { partNo7, splitSerial, parseFunc, funcKey, machineAxes, funcMatch } from './normalize.js';

const nowISO = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

function upsertMachine(m) {
  db.prepare(`
    INSERT INTO aps_machine (serial_no, alias, machine_func, func_norm, current_part, current_order,
                             sort_order, status, on_time, order_qty, good_qty, progress_pct, synced_at)
    VALUES (@serial_no, @alias, @machine_func, @func_norm, @current_part, @current_order,
            @sort_order, @status, @on_time, @order_qty, @good_qty, @progress_pct, @synced_at)
    ON CONFLICT(serial_no) DO UPDATE SET
      alias=excluded.alias, machine_func=excluded.machine_func, func_norm=excluded.func_norm,
      current_part=excluded.current_part, current_order=excluded.current_order,
      sort_order=excluded.sort_order, status=excluded.status, on_time=excluded.on_time,
      order_qty=excluded.order_qty, good_qty=excluded.good_qty, progress_pct=excluded.progress_pct,
      synced_at=excluded.synced_at
  `).run(m);
}

export async function syncMachines() {
  // 优先用开放接口（含状态与在产进度），未配置或失败时回落直连数据库
  let rows = [];
  let source = 'api';
  if (apiReady()) {
    try {
      const items = await getMachines();
      rows = items.map((i, idx) => ({
        serial_no: i.serial_no,
        machine_func: i.machine_func,
        current_part: i.part_no || null,
        current_order: i.order_seq || null,
        sort_order: idx + 1,
        status: i.status || null,
        on_time: i.on_time || null,
        order_qty: i.order_qty ?? null,
        good_qty: i.good_qty ?? null,
        progress_pct: i.progress_pct ?? null,
      }));
    } catch (e) {
      source = 'db';
      rows = [];
    }
  } else {
    source = 'db';
  }

  if (!rows.length && source === 'db') {
    rows = src.parts().prepare(
      'SELECT serial_no, machine_func, current_part_no, current_order_seq, sort_order FROM machine ORDER BY sort_order'
    ).all().map((r) => ({
      serial_no: r.serial_no,
      machine_func: r.machine_func,
      current_part: r.current_part_no || null,
      current_order: r.current_order_seq || null,
      sort_order: r.sort_order || 0,
    }));
  }

  const run = db.transaction(() => {
    let ok = 0;
    const warn = [];
    for (const r of rows) {
      const { serial, alias } = splitSerial(r.serial_no);
      if (!serial) continue;
      const alts = parseFunc(r.machine_func);
      if (!alts) warn.push(`${serial} 功能无法解析：${r.machine_func || '(空)'}`);
      upsertMachine({
        serial_no: serial,
        alias,
        machine_func: r.machine_func || null,
        func_norm: funcKey(alts),
        current_part: r.current_part || null,
        current_order: r.current_order || null,
        sort_order: r.sort_order || 0,
        status: r.status || null,
        on_time: r.on_time || null,
        order_qty: r.order_qty ?? null,
        good_qty: r.good_qty ?? null,
        progress_pct: r.progress_pct ?? null,
        synced_at: nowISO(),
      });
      ok++;
    }
    return { total: rows.length, ok, warn, source };
  });

  const res = run();
  log('machines', res.source === 'api' ? 'open-api' : 'parts.db', res.total, res.ok, res.total - res.ok,
    [res.source === 'api' ? '开放接口' : '直连数据库', ...res.warn].join('; '));
  return res;
}

/** 工艺册零件号 -> 零件系统 7 位号（图号优先，其次前缀） */
function buildCraftMapping() {
  const craftParts = src.craft().prepare('SELECT id, part_no, name, status, current_rev FROM parts').all();
  const bizParts = src.parts().prepare('SELECT part_no, drawing_no FROM part').all();

  const byDrawing = new Map();
  const bizPartNos = new Set();     // 规则：零件必须已存在于零件管理系统零件库，才允许导入
  for (const p of bizParts) {
    const p7 = partNo7(p.part_no);
    if (!p7) continue;
    bizPartNos.add(p7);
    const d = String(p.drawing_no || '').replace(/\s/g, '').toUpperCase();
    if (d) byDrawing.set(d, p7);
  }

  const bindings = db.prepare('SELECT part_no, craft_part_id FROM aps_part_binding').all();
  const bound = new Map(bindings.map((b) => [b.craft_part_id, partNo7(b.part_no)]));

  const mapped = [];
  const unmapped = [];

  for (const cp of craftParts) {
    if (bound.has(cp.id)) { mapped.push({ ...cp, part_no7: bound.get(cp.id), by: 'manual' }); continue; }

    const norm = String(cp.part_no || '').replace(/[\r\n\s]/g, '').toUpperCase();
    const p7self = partNo7(norm);
    const drawing = (norm.match(/D\d{6}/) || [])[0];

    let hit = null;
    if (drawing && byDrawing.has(drawing)) hit = { p7: byDrawing.get(drawing), by: 'drawing' };
    else if (p7self && bizPartNos.has(p7self)) hit = { p7: p7self, by: 'prefix' };

    // 零件不在零件库 → 不导入（即使工艺册里有）
    if (hit) mapped.push({ ...cp, part_no7: hit.p7, by: hit.by });
    else unmapped.push({ part_no: cp.part_no, reason: p7self && !bizPartNos.has(p7self) ? '零件不在零件库' : '未匹配' });
  }
  // 同一 7 位零件在工艺册里可能有多条记录（如归档旧版 + 现行版），只保留最优一条
  const RANK = { released: 3, active: 3, draft: 2, archived: 1 };
  const best = new Map();
  for (const m of mapped) {
    const cur = best.get(m.part_no7);
    const rank = RANK[m.status] ?? 0;
    if (!cur || rank > cur.rank || (rank === cur.rank && m.id > cur.part.id)) {
      best.set(m.part_no7, { part: m, rank });
    }
  }
  const finalMapped = [...best.values()].map((v) => v.part);

  return { mapped: finalMapped, unmapped, dropped: mapped.length - finalMapped.length };
}

export function syncCraft() {
  const { mapped, unmapped, dropped } = buildCraftMapping();
  const craftDb = src.craft();
  const opStmt = craftDb.prepare(
    'SELECT seq, op_type, content, equipment FROM operations WHERE part_id = ? ORDER BY seq'
  );

  const dict = new Map(db.prepare('SELECT func_raw, func_norm FROM aps_func_dict').all().map((d) => [d.func_raw, d.func_norm]));

  const run = db.transaction(() => {
    db.prepare('DELETE FROM aps_craft_part').run();
    db.prepare('DELETE FROM aps_craft_op').run();

    let opTotal = 0, opBadFunc = 0, filtered = 0; const noOps = [];
    for (const m of mapped) {
      db.prepare('INSERT OR REPLACE INTO aps_craft_part(part_no7, craft_part_id, craft_part_no, matched_by) VALUES (?,?,?,?)')
        .run(m.part_no7, m.id, m.part_no, m.by);

      // 只排"数控加工"工序：其余（氧化/喷砂/镭雕/点胶等）当前无本厂产能，不参与排产
      const allOps = opStmt.all(m.id);
      const seenSeq = new Set();
      const ops = allOps.filter((op) => {
        const name = String(op.op_type || '');
        if (!/CNC|数控/i.test(name)) return false;
        if (seenSeq.has(op.seq)) return false;   // 工艺册里有重复工序行，按 seq 去重
        seenSeq.add(op.seq);
        return true;
      });
      filtered += allOps.length - ops.length;
      if (!ops.length) { noOps.push(m.part_no7); continue; }

      for (const op of ops) {
        const raw = (op.equipment || '').trim();
        let alts = parseFunc(raw);
        let key = funcKey(alts);
        if (!key && raw && dict.has(raw)) key = dict.get(raw);
        if (!key) opBadFunc++;
        db.prepare('INSERT INTO aps_craft_op(part_no7, seq, op_name, func_raw, func_norm, func_ok) VALUES (?,?,?,?,?,?)')
          .run(m.part_no7, op.seq, op.op_type, raw || null, key, key ? 1 : 0);
        opTotal++;
      }
    }
    return { parts: mapped.length, opTotal, opBadFunc, filtered, noOps, unmapped, dropped };
  });

  const res = run();
  log('craft', 'craft.db', res.parts, res.parts, res.unmapped.length,
    [res.unmapped.length ? `未导入零件 ${res.unmapped.length} 个` : '',
     `非 CNC 工序已过滤 ${res.filtered} 条`,
     res.noOps.length ? `无 CNC 工序零件 ${res.noOps.length} 个` : '',
     res.dropped ? `重复零件记录已去重 ${res.dropped} 条` : '',
     res.opBadFunc ? `CNC 工序缺设备功能 ${res.opBadFunc} 条` : ''].filter(Boolean).join('; '));
  return res;
}

export async function syncPool() {
  const pdb = src.parts();
  const orders = pdb.prepare(`
    SELECT oi.np_order_no, oi.line_no, oi.part_no, oi.order_qty, oi.order_date,
           oi.drawing_no, oi.material, oi.finishing, oi.finished_qty,
           p.name AS part_name
    FROM order_item oi
    LEFT JOIN part p ON p.part_no = oi.part_no
    WHERE COALESCE(oi.order_qty, 0) > 0
  `).all();

  const goodStmt = pdb.prepare(
    'SELECT COALESCE(SUM(good_qty),0) AS g FROM report WHERE np_order_no = ? AND (line_no = ? OR (line_no IS NULL AND ? IS NULL))'
  );
  // 在产机台按「订单号 + 零件」匹配：同一订单可能有多个零件在不同机台上
  const machineOfOrder = new Map();
  for (const r of pdb.prepare(
    'SELECT current_order_seq, current_part_no, serial_no FROM machine WHERE current_order_seq IS NOT NULL'
  ).all()) {
    const serial = splitSerial(r.serial_no).serial;
    const part7 = partNo7(r.current_part_no);
    if (!machineOfOrder.has(r.current_order_seq)) machineOfOrder.set(r.current_order_seq, []);
    machineOfOrder.get(r.current_order_seq).push({ part7, serial });
  }

  // 交期：由下单台账开放接口提供（接口未提供时为空，交期列留空）
  let dueInfo = { map: new Map(), withDue: 0, total: 0, field: null };
  if (apiReady()) {
    try { dueInfo = await getOrderDues(); } catch { /* 接口不可用则留空 */ }
  }

  const durSet = new Set(db.prepare('SELECT DISTINCT part_no7 FROM aps_duration').all().map((r) => r.part_no7));
  const opsByPart = new Map();
  for (const row of db.prepare('SELECT part_no7, func_norm, func_ok FROM aps_craft_op').all()) {
    if (!opsByPart.has(row.part_no7)) opsByPart.set(row.part_no7, []);
    opsByPart.get(row.part_no7).push(row);
  }
  const machines = db.prepare('SELECT serial_no, func_norm, in_service FROM aps_machine WHERE in_service = 1').all()
    .map((m) => ({ ...m, axes: machineAxes(m.func_norm) }));

  const run = db.transaction(() => {
    // 增量导入：按「订单号 + PO 款号」upsert，重复的跳过（不覆盖 state / 挂起）
    const upsert = db.prepare(`
      INSERT INTO aps_pool
      (order_no, po_no, part_no, part_no7, part_name, material, finishing, drawing_no,
       order_qty, reported_good, remain_qty, order_date, due_date, current_machine, state, block_reason, synced_at)
      VALUES (@order_no, @po_no, @part_no, @part_no7, @part_name, @material, @finishing, @drawing_no,
              @order_qty, @reported_good, @remain_qty, @order_date, @due_date, @current_machine, 'waiting', @block_reason, @synced_at)
      ON CONFLICT(order_no, po_no) DO UPDATE SET
        part_no=excluded.part_no, part_no7=excluded.part_no7, part_name=excluded.part_name,
        material=excluded.material, finishing=excluded.finishing, drawing_no=excluded.drawing_no,
        order_qty=excluded.order_qty, reported_good=excluded.reported_good, remain_qty=excluded.remain_qty,
        order_date=excluded.order_date, due_date=excluded.due_date, current_machine=excluded.current_machine,
        block_reason=excluded.block_reason, synced_at=excluded.synced_at
    `);

    let total = 0, ok = 0, added = 0, updated = 0, stale = 0;
    const reasons = {};
    const seen = new Set();

    for (const o of orders) {
      const reported = goodStmt.get(o.np_order_no, o.line_no ?? null, o.line_no ?? null).g || 0;
      const finished = Math.max(Number(o.finished_qty || 0), Number(reported || 0));
      const remain = Number(o.order_qty) - finished;
      const key = `${o.np_order_no}\u0000${o.line_no ?? ''}`;
      seen.add(key);
      if (remain <= 0) continue;   // 已完成的不进池
      total++;

      const p7 = partNo7(o.part_no);
      const blocks = [];
      const ops = opsByPart.get(p7) || [];
      if (!p7) blocks.push('零件号无法解析');
      else if (!ops.length) blocks.push('无 CNC 工序');
      else if (ops.some((x) => !x.func_ok)) {
        blocks.push('缺设备功能');
      } else {
        const usable = ops.every((x) => machines.some((m) => {
          const alts = x.func_norm ? x.func_norm.split('|').map((g) => g.split('+').map(Number)) : null;
          return funcMatch(alts, m.axes);
        }));
        if (!usable) blocks.push('无机台可用');
      }
      if (p7 && !durSet.has(p7)) blocks.push('缺工期');

      const reason = blocks.length ? blocks.join(' / ') : null;
      if (!reason) ok++;
      else reasons[blocks[0]] = (reasons[blocks[0]] || 0) + 1;

      const before = db.prepare('SELECT id FROM aps_pool WHERE order_no=? AND COALESCE(po_no,\'\')=COALESCE(?,\'\')')
        .get(o.np_order_no, o.line_no ?? null);

      upsert.run({
        order_no: o.np_order_no,
        po_no: o.line_no != null ? String(o.line_no) : null,
        part_no: o.part_no,
        part_no7: p7,
        part_name: o.part_name || null,
        material: o.material || null,
        finishing: o.finishing || null,
        drawing_no: o.drawing_no || null,
        order_qty: Number(o.order_qty),
        reported_good: reported,
        remain_qty: remain,
        order_date: o.order_date || null,
        due_date: dueInfo.map.get(`${o.np_order_no}|${o.line_no ?? ''}`) || null,
        current_machine: (() => {
          const list = machineOfOrder.get(o.np_order_no) || [];
          return (list.find((x) => x.part7 && x.part7 === p7) || {}).serial || null;
        })(),
        block_reason: reason,
        synced_at: nowISO(),
      });
      if (before) updated++; else added++;
    }

    // 源系统里已完成 / 不存在的行移出池（挂起的不动，等人工恢复）
    const poolRows = db.prepare("SELECT id, order_no, po_no, state FROM aps_pool").all();
    for (const row of poolRows) {
      const key = `${row.order_no}\u0000${row.po_no ?? ''}`;
      if (!seen.has(key) && row.state !== 'hold') {
        db.prepare('DELETE FROM aps_pool WHERE id = ?').run(row.id);
        stale++;
      }
    }

    return { total, ok, blocked: total - ok, added, updated, stale, reasons };
  });

  const res = run();
  log('pool', 'parts.db', res.total, res.ok, res.blocked,
    `新增 ${res.added} / 更新 ${res.updated} / 移出 ${res.stale}；交期 ${dueInfo.withDue}/${dueInfo.total}`
    + (dueInfo.field ? `（字段 ${dueInfo.field}）` : '（接口未提供交期字段）')
    + '；' + JSON.stringify(res.reasons));
  return res;
}

export async function syncAll() {
  return { machines: await syncMachines(), craft: syncCraft(), pool: await syncPool() };
}

function log(kind, source, total, ok, failed, detail) {
  db.prepare('INSERT INTO aps_sync_log(kind, source, total, ok, failed, detail) VALUES (?,?,?,?,?,?)')
    .run(kind, source, total, ok, failed, detail || null);
}
