import { Router } from 'express';
import { db, settings } from '../db.js';
import * as src from '../source/conn.js';
import { syncAll, syncMachines, syncCraft, syncPool } from '../services/sync.js';
import { partNo7 } from '../services/normalize.js';
import { runSchedule } from '../services/engine.js';
import { resolveDues, applyDuesToPool, readOrderDue } from '../services/due.js';

export const api = Router();

api.get('/overview', (req, res) => {
  const one = (sql) => db.prepare(sql).get().n;
  res.json({
    machines: one('SELECT COUNT(*) n FROM aps_machine'),
    machines_off: one('SELECT COUNT(*) n FROM aps_machine WHERE in_service = 0'),
    pool_total: one('SELECT COUNT(*) n FROM aps_pool'),
    pool_ready: one("SELECT COUNT(*) n FROM aps_pool WHERE block_reason IS NULL"),
    pool_blocked: one("SELECT COUNT(*) n FROM aps_pool WHERE block_reason IS NOT NULL"),
    durations: one('SELECT COUNT(*) n FROM aps_duration'),
    craft_parts: one('SELECT COUNT(*) n FROM aps_craft_part'),
    craft_ops: one('SELECT COUNT(*) n FROM aps_craft_op'),
    craft_ops_nofunc: one('SELECT COUNT(*) n FROM aps_craft_op WHERE func_ok = 0'),
    last_sync: db.prepare('SELECT kind, total, ok, failed, detail, created_at FROM aps_sync_log ORDER BY id DESC LIMIT 6').all(),
    sources: src.sourceInfo(),
  });
});

api.get('/machines', (req, res) => {
  res.json(db.prepare(`
    SELECT m.*, 
      (SELECT COUNT(*) FROM aps_pool p WHERE p.current_machine = m.serial_no) AS working_orders
    FROM aps_machine m ORDER BY m.sort_order, m.serial_no
  `).all());
});

api.put('/machines/:serial/service', (req, res) => {
  const { in_service, reason, by } = req.body || {};
  if (in_service !== 0 && in_service !== 1) return res.status(400).json({ error: 'in_service 必须是 0 或 1' });
  const row = db.prepare('SELECT * FROM aps_machine WHERE serial_no = ?').get(req.params.serial);
  if (!row) return res.status(404).json({ error: '机台不存在' });
  if (!in_service && !String(reason || '').trim()) return res.status(400).json({ error: '屏蔽必须填写原因' });
  db.prepare(`UPDATE aps_machine SET in_service=?, block_reason=?, block_by=?, blocked_at=? WHERE serial_no=?`)
    .run(in_service, in_service ? null : reason, in_service ? null : (by || 'admin'),
      in_service ? null : new Date().toISOString().slice(0, 19).replace('T', ' '), req.params.serial);
  res.json({ ok: true });
});

api.get('/durations', (req, res) => {
  res.json(db.prepare('SELECT * FROM aps_duration ORDER BY part_no7, base_qty').all());
});

api.post('/durations', (req, res) => {
  const b = req.body || {};
  const p7 = partNo7(b.part_no7);
  if (!p7) return res.status(400).json({ error: '零件号需为 7 位数字开头' });
  if (!(Number(b.base_qty) > 0)) return res.status(400).json({ error: '基准数量必须大于 0' });
  if (!(Number(b.days) > 0)) return res.status(400).json({ error: '生产天数必须大于 0' });
  try {
    const info = db.prepare(`
      INSERT INTO aps_duration (part_no7, func_norm, base_qty, days, setup_hours, deburr_hours, note, updated_by)
      VALUES (?,?,?,?,?,?,?,?)
    `).run(p7, b.func_norm || null, Number(b.base_qty), Number(b.days),
      Number(b.setup_hours || 0), Number(b.deburr_hours || 0), b.note || null, b.updated_by || null);
    res.json({ id: info.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ error: e.message.includes('UNIQUE') ? '同零件/功能/基准数量已存在' : e.message });
  }
});

api.put('/durations/:id', (req, res) => {
  const b = req.body || {};
  const row = db.prepare('SELECT * FROM aps_duration WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '记录不存在' });
  db.prepare(`UPDATE aps_duration SET base_qty=?, days=?, setup_hours=?, deburr_hours=?, func_norm=?, note=?,
              updated_by=?, updated_at=datetime('now','localtime') WHERE id=?`)
    .run(Number(b.base_qty ?? row.base_qty), Number(b.days ?? row.days),
      Number(b.setup_hours ?? row.setup_hours), Number(b.deburr_hours ?? row.deburr_hours),
      b.func_norm !== undefined ? (b.func_norm || null) : row.func_norm,
      b.note !== undefined ? b.note : row.note,
      b.updated_by || row.updated_by, req.params.id);
  res.json({ ok: true });
});

api.delete('/durations/:id', (req, res) => {
  db.prepare('DELETE FROM aps_duration WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

api.get('/pool', (req, res) => {
  const { reason = '', q = '' } = req.query;
  let sql = `SELECT * FROM aps_pool WHERE 1=1`;
  const params = [];
  if (reason === 'none') sql += ' AND block_reason IS NULL';
  else if (reason === 'any') sql += ' AND block_reason IS NOT NULL';
  else if (reason) { sql += ' AND block_reason LIKE ?'; params.push(`%${reason}%`); }
  if (q) { sql += ' AND (order_no LIKE ? OR part_no LIKE ? OR part_no7 LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  sql += ' ORDER BY order_date, order_no, po_no';
  res.json(db.prepare(sql).all(...params));
});

api.put('/pool/hold', (req, res) => {
  const { order_no, po_no, part_no, hold } = req.body || {};
  if (!order_no || !part_no) return res.status(400).json({ error: '需要 order_no 与 part_no' });
  const row = db.prepare('SELECT id FROM aps_pool WHERE order_no=? AND part_no=? AND COALESCE(po_no,\'\')=COALESCE(?,\'\')')
    .get(order_no, part_no, po_no ?? null);
  if (!row) return res.status(404).json({ error: '订单行不存在' });
  db.prepare('UPDATE aps_pool SET state=? WHERE id=?').run(hold ? 'hold' : 'waiting', row.id);
  res.json({ ok: true, state: hold ? 'hold' : 'waiting' });
});

api.get('/craft/:part7', (req, res) => {
  res.json({
    part: db.prepare('SELECT * FROM aps_craft_part WHERE part_no7 = ?').get(req.params.part7),
    ops: db.prepare('SELECT * FROM aps_craft_op WHERE part_no7 = ? ORDER BY seq').all(req.params.part7),
  });
});

api.get('/func-dict', (req, res) => res.json(db.prepare('SELECT * FROM aps_func_dict ORDER BY func_raw').all()));

api.post('/func-dict', (req, res) => {
  const { func_raw, func_norm, remark } = req.body || {};
  if (!func_raw || !func_norm) return res.status(400).json({ error: 'func_raw / func_norm 必填' });
  db.prepare(`INSERT INTO aps_func_dict(func_raw, func_norm, remark, updated_at) VALUES (?,?,?,datetime('now','localtime'))
              ON CONFLICT(func_raw) DO UPDATE SET func_norm=excluded.func_norm, remark=excluded.remark, updated_at=datetime('now','localtime')`)
    .run(func_raw, func_norm, remark || null);
  res.json({ ok: true });
});

api.get('/settings', (req, res) => res.json(settings()));
api.put('/settings', (req, res) => {
  const up = db.prepare('INSERT INTO aps_setting(k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v');
  const run = db.transaction((obj) => { for (const [k, v] of Object.entries(obj || {})) up.run(k, String(v)); });
  run(req.body);
  res.json(settings());
});

api.post('/sync', async (req, res) => {
  const kind = req.body?.kind || 'all';
  src.resetConnections();
  try {
    const out = kind === 'all' ? await syncAll()
      : kind === 'machines' ? { machines: await syncMachines() }
        : kind === 'craft' ? { craft: syncCraft() }
          : { pool: await syncPool() };
    res.json({ ok: true, kind, out });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ---------- 排程 ----------
api.post('/schedule/run', (req, res) => {
  try {
    const out = runSchedule({ createdBy: req.body?.createdBy || '计划员' });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

api.get('/schedule/runs', (req, res) => {
  res.json(db.prepare(`SELECT r.*, 
      (SELECT COUNT(*) FROM aps_task t WHERE t.run_id = r.id) AS task_count,
      (SELECT COUNT(*) FROM aps_promise p WHERE p.run_id = r.id) AS promise_count
    FROM aps_run r ORDER BY r.id DESC`).all());
});

api.get('/schedule/:id', (req, res) => {
  const run = db.prepare('SELECT * FROM aps_run WHERE id = ?').get(req.params.id);
  if (!run) return res.status(404).json({ error: '批次不存在' });
  res.json({
    run,
    tasks: db.prepare('SELECT * FROM aps_task WHERE run_id = ? ORDER BY machine_serial, plan_start').all(req.params.id),
    promises: db.prepare('SELECT * FROM aps_promise WHERE run_id = ? ORDER BY promise_date').all(req.params.id),
    machines: db.prepare('SELECT serial_no, alias, machine_func FROM aps_machine WHERE in_service = 1 ORDER BY sort_order').all(),
  });
});

// ---------- 交期（受控资料库 → 生产单） ----------
api.post('/due/resolve', async (req, res) => {
  try {
    const rows = db.prepare('SELECT DISTINCT order_no FROM aps_pool').all();
    const out = await resolveDues(db, rows.map((r) => r.order_no), req.body?.by || 'system');
    const filled = applyDuesToPool(db);
    res.json({ ok: true, ...out, pool_filled: filled });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

api.get('/due/:orderNo', async (req, res) => {
  try { res.json(await readOrderDue(req.params.orderNo)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

api.get('/dues', (req, res) => res.json(db.prepare('SELECT * FROM aps_order_due ORDER BY order_no').all()));
