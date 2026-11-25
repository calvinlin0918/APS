-- APS 自有库 · M1 结构（与 docs/07 技术设计一致）
PRAGMA journal_mode = WAL;

-- 设备（映射零件系统机台，只存本地开关）
CREATE TABLE IF NOT EXISTS aps_machine (
  serial_no     TEXT PRIMARY KEY,
  alias         TEXT,
  machine_func  TEXT,
  func_norm     TEXT,
  current_part  TEXT,
  current_order TEXT,
  sort_order    INTEGER DEFAULT 0,
  status        TEXT,              -- running / idle / down（来自开放接口）
  on_time       TEXT,              -- 当前订单上机时间
  order_qty     INTEGER,           -- 当前订单数量
  good_qty      INTEGER,           -- 当前订单良品
  progress_pct  REAL,              -- 当前订单进度
  in_service    INTEGER NOT NULL DEFAULT 1,
  block_reason  TEXT,
  block_by      TEXT,
  blocked_at    TEXT,
  synced_at     TEXT
);

-- 工期录入表
CREATE TABLE IF NOT EXISTS aps_duration (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  part_no7      TEXT NOT NULL,
  func_norm     TEXT,
  base_qty      INTEGER NOT NULL,
  days          REAL NOT NULL,
  setup_hours   REAL DEFAULT 0,
  deburr_hours  REAL DEFAULT 0,
  note          TEXT,
  updated_by    TEXT,
  updated_at    TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(part_no7, func_norm, base_qty)
);

-- 参数
CREATE TABLE IF NOT EXISTS aps_setting (k TEXT PRIMARY KEY, v TEXT);

-- 工艺缓存（从工艺册只读同步）
CREATE TABLE IF NOT EXISTS aps_craft_part (
  part_no7      TEXT PRIMARY KEY,
  craft_part_id INTEGER,
  craft_part_no TEXT,
  matched_by    TEXT
);
CREATE TABLE IF NOT EXISTS aps_craft_op (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  part_no7   TEXT NOT NULL,
  seq        INTEGER,
  op_name    TEXT,
  func_raw   TEXT,
  func_norm  TEXT,
  func_ok    INTEGER DEFAULT 0   -- 0=功能无法解析/为空
);
CREATE INDEX IF NOT EXISTS idx_craft_op_part ON aps_craft_op(part_no7, seq);

-- 功能字典（非轴数写法的兜底映射，如 车铣复合 / VMC850）
CREATE TABLE IF NOT EXISTS aps_func_dict (
  func_raw   TEXT PRIMARY KEY,
  func_norm  TEXT NOT NULL,       -- 如 "3+5"
  remark     TEXT,
  updated_at TEXT
);

-- 订单池快照
CREATE TABLE IF NOT EXISTS aps_pool (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no       TEXT NOT NULL,
  po_no          TEXT,
  part_no        TEXT NOT NULL,
  part_no7       TEXT,
  part_name      TEXT,
  material       TEXT,
  finishing      TEXT,
  drawing_no     TEXT,
  order_qty      INTEGER,
  reported_good  INTEGER,
  remain_qty     INTEGER,
  order_date     TEXT,
  due_date       TEXT,            -- 客户交期（来自下单台账开放接口）
  current_machine TEXT,
  state          TEXT DEFAULT 'waiting',
  block_reason   TEXT,
  synced_at      TEXT,
  UNIQUE(order_no, po_no)
);

-- 排产批次 / 任务 / 交期（M2 使用，先建表）
CREATE TABLE IF NOT EXISTS aps_run (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_no TEXT UNIQUE,
  status TEXT DEFAULT 'draft',
  created_by TEXT, submitted_by TEXT, locked_by TEXT, unlocked_reason TEXT,
  param_json TEXT, stats_json TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  locked_at TEXT
);
CREATE TABLE IF NOT EXISTS aps_task (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES aps_run(id) ON DELETE CASCADE,
  order_no TEXT, po_no TEXT, part_no7 TEXT,
  machine_serial TEXT NOT NULL,
  plan_start TEXT NOT NULL, plan_end TEXT NOT NULL,
  plan_qty INTEGER,
  setup_min REAL DEFAULT 0, deburr_min REAL DEFAULT 0,
  is_new_machine INTEGER DEFAULT 0,
  seq_no INTEGER, kind TEXT DEFAULT 'run'
);
CREATE TABLE IF NOT EXISTS aps_promise (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER, order_no TEXT, po_no TEXT, part_no7 TEXT, qty INTEGER,
  plan_start TEXT, plan_finish TEXT,
  buffer_days INTEGER, promise_date TEXT,
  due_date TEXT, late_days INTEGER,
  end_machine_serial TEXT, is_new_machine INTEGER,
  confidence TEXT, created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS aps_part_binding (
  part_no TEXT PRIMARY KEY, craft_part_id INTEGER, bound_by TEXT, bound_at TEXT
);

CREATE TABLE IF NOT EXISTS aps_sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT, source TEXT, total INTEGER, ok INTEGER, failed INTEGER,
  detail TEXT, created_at TEXT DEFAULT (datetime('now','localtime'))
);

-- 订单交期缓存（从受控资料库的生产单解析）
CREATE TABLE IF NOT EXISTS aps_order_due (
  order_no     TEXT PRIMARY KEY,
  due_date     TEXT,
  due_raw      TEXT,
  confidence   TEXT,              -- auto-text / low / none / manual
  source_file  TEXT,
  dossier_dir  TEXT,
  candidates   TEXT,
  resolved_at  TEXT,
  resolved_by  TEXT
);
