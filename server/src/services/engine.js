import { db, settings } from '../db.js';
import * as src from '../source/conn.js';
import { machineAxes, funcMatch } from './normalize.js';

const SHIFT_START_H = 8;     // 每天 08:00 开工
const LUNCH_H = 1;           // 12:00-13:00 午休
const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** 从 start 起累加 workMin 个"工作分钟"，跳过午休与非工作时段 */
function addWorkMinutes(start, workMin) {
  const d = new Date(start);
  let remain = workMin;
  for (let guard = 0; guard < 4000 && remain > 0; guard++) {
    if (d.getHours() < SHIFT_START_H) { d.setHours(SHIFT_START_H, 0, 0, 0); }
    if (d.getHours() >= SHIFT_START_H + 8) { // 当天 17:00 后 → 次日
      d.setDate(d.getDate() + 1); d.setHours(SHIFT_START_H, 0, 0, 0); continue;
    }
    if (d.getHours() === SHIFT_START_H + 4) { d.setHours(SHIFT_START_H + 4 + LUNCH_H, 0, 0, 0); } // 12:00 → 13:00
    const dayEnd = new Date(d); dayEnd.setHours(SHIFT_START_H + 8, 0, 0, 0);
    const avail = Math.max(0, (dayEnd - d) / 60000);
    const take = Math.min(avail, remain);
    d.setMinutes(d.getMinutes() + take);
    remain -= take;
    if (remain > 0) { d.setDate(d.getDate() + 1); d.setHours(SHIFT_START_H, 0, 0, 0); }
  }
  return d;
}

/** 机台-零件是否首次使用（用于新设备提醒） */
function loadUsedMachines() {
  const map = new Map();
  try {
    const rows = src.parts().prepare('SELECT part_no, machine_serial FROM part_machine').all();
    for (const r of rows) {
      const m = String(r.part_no || '').match(/^\s*(\d{7})/);
      if (!m) continue;
      const s = String(r.machine_serial || '').match(/^\s*([0-9A-Za-z-]+)/);
      if (!s) continue;
      if (!map.has(m[1])) map.set(m[1], new Set());
      map.get(m[1]).add(s[1]);
    }
  } catch { /* 源库不可用时不做新设备判定 */ }
  return map;
}

const round2 = (v) => Math.round(v * 100) / 100;

export function runSchedule({ createdBy = '计划员', horizonDays = null } = {}) {
  const cfg = settings();
  const bufferDays = Number(cfg.buffer_days || 7);
  const deburrRatio = Number(cfg.deburr_occupy_ratio ?? 0.5);
  const shiftMinutes = Number(cfg.shift_minutes || 480);

  const machines = db.prepare('SELECT * FROM aps_machine WHERE in_service = 1').all()
    .map((m) => ({ ...m, axes: machineAxes(m.func_norm) }))
    .filter((m) => m.axes);
  if (!machines.length) throw new Error('没有可用机台（全部被屏蔽或功能未配置）');

  // 排序：客户交期优先（接口提供时），其次下单日
  const orders = db.prepare(`
    SELECT * FROM aps_pool WHERE block_reason IS NULL AND state <> 'hold'
    ORDER BY COALESCE(due_date,'9999-12-31'), COALESCE(order_date,'9999-12-31'),
             order_no, CAST(po_no AS INTEGER)
  `).all();
  if (!orders.length) throw new Error('订单池没有可排订单（都缺工期或缺设备功能）');

  const durationOf = (p7, funcNorm) => db.prepare(
    'SELECT * FROM aps_duration WHERE part_no7 = ? AND (func_norm = ? OR func_norm IS NULL) ORDER BY func_norm IS NULL LIMIT 1'
  ).get(p7, funcNorm || '');

  const opsOf = (p7) => db.prepare('SELECT * FROM aps_craft_op WHERE part_no7 = ? ORDER BY seq').all(p7);
  const usedMachines = loadUsedMachines();

  const cursor = new Map(machines.map((m) => [m.serial_no, new Date()]));
  const tasks = [];
  const promises = [];
  const skipped = [];

  let no = 0;
  for (const o of orders) {
    const dur = durationOf(o.part_no7, null);
    if (!dur) { skipped.push(`${o.order_no} PO${o.po_no}：缺工期`); continue; }

    const ops = opsOf(o.part_no7);
    if (!ops.length) { skipped.push(`${o.order_no} PO${o.po_no}：无 CNC 工序`); continue; }

    const dailyCap = dur.base_qty / dur.days;                 // 件/天
    const perPieceMin = (shiftMinutes / dailyCap);            // 分钟/件（线性）
    let earliest = new Date();
    let lastEnd = null;
    let lastMachine = null;
    let placed = false;

    for (const op of ops) {
      const alts = op.func_norm ? op.func_norm.split('|').map((g) => g.split('+').map(Number)) : null;
      const cands = machines.filter((m) => funcMatch(alts, m.axes));
      if (!cands.length) { skipped.push(`${o.order_no} PO${o.po_no}：工序${op.seq}无机台可用`); break; }

      // 选最早可用的机台
      let best = null;
      for (const m of cands) {
        const start = new Date(Math.max(cursor.get(m.serial_no).getTime(), earliest.getTime()));
        if (!best || start < best.start) best = { m, start };
      }

      const runMin = Math.max(1, Math.round(o.remain_qty * perPieceMin));
      const setupMin = (dur.setup_hours || 0) * 60;
      const deburrMin = (dur.deburr_hours || 0) * 60;
      const occupyAfter = Math.round(deburrMin * deburrRatio);   // 占机台的那一半

      const startWithSetup = best.start;
      const end = addWorkMinutes(startWithSetup, setupMin + runMin + occupyAfter);
      cursor.set(best.m.serial_no, end);

      const isNew = usedMachines.size
        ? !(usedMachines.get(o.part_no7)?.has(best.m.serial_no))
        : false;

      tasks.push({
        run_id: null, order_no: o.order_no, po_no: o.po_no, part_no7: o.part_no7,
        machine_serial: best.m.serial_no, plan_start: fmt(startWithSetup), plan_end: fmt(end),
        plan_qty: o.remain_qty, setup_min: round2(setupMin), deburr_min: round2(deburrMin),
        is_new_machine: isNew ? 1 : 0, seq_no: ++no, kind: 'run',
      });

      // 交期：完工 + 未占机台的那部分去毛刺 + 缓冲
      const finish = addWorkMinutes(end, Math.round(deburrMin * (1 - deburrRatio)));
      earliest = finish;
      lastEnd = finish;
      lastMachine = best.m.serial_no;
      placed = true;
    }

    if (placed && lastEnd) {
      const promise = new Date(lastEnd); promise.setDate(promise.getDate() + bufferDays);
      const lateDays = o.due_date
        ? Math.round((promise - new Date(`${o.due_date}T00:00:00`)) / 86400000) : null;
      promises.push({
        order_no: o.order_no, po_no: o.po_no, part_no7: o.part_no7, qty: o.remain_qty,
        due_date: o.due_date || null, late_days: lateDays,
        plan_start: tasks.filter((t) => t.order_no === o.order_no && t.po_no === o.po_no)[0]?.plan_start,
        plan_finish: fmt(lastEnd), buffer_days: bufferDays, promise_date: fmt(promise).slice(0, 10),
        end_machine_serial: lastMachine, is_new_machine: tasks.filter((t) => t.order_no === o.order_no && t.po_no === o.po_no).some((t) => t.is_new_machine) ? 1 : 0,
        confidence: dur.note?.includes('报工') ? 'mid' : 'low',
      });
    }
  }

  if (!tasks.length) throw new Error(`没有排出任何任务：${skipped.slice(0, 3).join('；')}`);

  const runNo = `RUN-${new Date().getFullYear()}${pad(new Date().getMonth() + 1)}${pad(new Date().getDate())}-${String(db.prepare('SELECT COUNT(*) n FROM aps_run').get().n + 1).padStart(2, '0')}`;
  const stats = {
    orders: new Set(tasks.map((t) => `${t.order_no}/${t.po_no}`)).size,
    tasks: tasks.length,
    machines_used: new Set(tasks.map((t) => t.machine_serial)).size,
    new_machine_tasks: tasks.filter((t) => t.is_new_machine).length,
    buffer_days: bufferDays,
    deburr_occupy_ratio: deburrRatio,
    skipped: skipped.length,
  };

  const tx = db.transaction(() => {
    const runId = db.prepare(`INSERT INTO aps_run(run_no, status, created_by, param_json, stats_json, created_at)
      VALUES (?,?,?,?,?, datetime('now','localtime'))`)
      .run(runNo, 'draft', createdBy, JSON.stringify({ bufferDays, deburrRatio, shiftMinutes }), JSON.stringify(stats)).lastInsertRowid;

    const insTask = db.prepare(`INSERT INTO aps_task
      (run_id, order_no, po_no, part_no7, machine_serial, plan_start, plan_end, plan_qty,
       setup_min, deburr_min, is_new_machine, seq_no, kind)
      VALUES (@run_id,@order_no,@po_no,@part_no7,@machine_serial,@plan_start,@plan_end,@plan_qty,
              @setup_min,@deburr_min,@is_new_machine,@seq_no,@kind)`);
    for (const t of tasks) insTask.run({ ...t, run_id: runId });

    const insP = db.prepare(`INSERT INTO aps_promise
      (run_id, order_no, po_no, part_no7, qty, plan_start, plan_finish, buffer_days, promise_date,
       due_date, late_days, end_machine_serial, is_new_machine, confidence)
      VALUES (@run_id,@order_no,@po_no,@part_no7,@qty,@plan_start,@plan_finish,@buffer_days,@promise_date,
              @due_date,@late_days,@end_machine_serial,@is_new_machine,@confidence)`);
    for (const p of promises) insP.run({ ...p, run_id: runId });

    return runId;
  });

  const runId = tx();
  return { runId, runNo, stats, skipped };
}
