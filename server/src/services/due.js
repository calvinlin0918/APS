import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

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
const PY_SCRIPT = String.raw`
import glob, json, os, re, sys, datetime
import openpyxl

d = sys.argv[1]
out = {"dir": d, "file": None, "order_no": None, "order_date": None,
       "order_due_raw": None, "parts": [], "rows": 0}
files = sorted(glob.glob(os.path.join(d, "*生产单*.xlsx")))
if not files:
    print(json.dumps(out, ensure_ascii=False)); sys.exit(0)
f = files[-1]
out["file"] = os.path.basename(f)
wb = openpyxl.load_workbook(f, data_only=True)

DATE_RE = re.compile(r"(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日|((?:20\d{2})[-\/])(\d{1,2})[-\/](\d{1,2})")

def parse_dates(text, year):
    items = []
    for m in DATE_RE.finditer(text or ""):
        if m.group(3):
            y = int(m.group(1)) if m.group(1) else year
            mo, dd = int(m.group(2)), int(m.group(3))
        else:
            y, mo, dd = int(m.group(4)[:4]), int(m.group(5)), int(m.group(6))
        tail = text[m.end(): m.end() + 10]
        head = text[max(0, m.start() - 14): m.start()]
        kind = "ship" if "出货" in tail else ("book" if "预约" in tail else ("ship" if "出货" in head else "other"))
        qty = None
        qm = re.search(r"(\d+)\s*件", text[max(0, m.start() - 16): m.start()])
        if qm: qty = int(qm.group(1))
        items.append({"date": "%04d-%02d-%02d" % (y, mo, dd), "kind": kind, "qty": qty})
    return items

for ws in wb.worksheets:
    hdr_row = col_np = col_cnc = col_part = None
    order_no = order_date = order_due_raw = None
    for row in ws.iter_rows(min_row=1, max_row=40, max_col=30):
        for c in row:
            v = str(c.value or "").strip()
            if not v:
                continue
            nxt = ws.cell(row=c.row, column=c.column + 1).value
            if v == "NP出货时间":
                hdr_row, col_np = c.row, c.column
            elif v == "CNC交期":
                col_cnc = c.column
            elif v in ("Part No", "Part No.", "零件号", "产品名称", "Part Name") and not col_part:
                col_part = c.column
            elif v in ("订单号", "订单编号"):
                order_no = str(nxt or "").strip()
            elif v in ("下单日期", "订单日期"):
                order_date = nxt.strftime("%Y-%m-%d") if isinstance(nxt, (datetime.date, datetime.datetime)) else (str(nxt)[:10] if nxt else None)
            elif ("出货时间" in v or "交货期" in v or "交期" in v) and "NP" not in v and isinstance(nxt, str) and nxt.strip():
                order_due_raw = nxt.strip()
    if order_no and not out["order_no"]: out["order_no"] = order_no
    if order_date and not out["order_date"]: out["order_date"] = order_date
    if order_due_raw and not out["order_due_raw"]: out["order_due_raw"] = order_due_raw
    if not col_np:
        continue
    year = int((order_date or "2026")[:4])
    for r in range(hdr_row + 1, ws.max_row + 1):
        npv = str(ws.cell(row=r, column=col_np).value or "").strip()
        cnc = str(ws.cell(row=r, column=col_cnc).value or "").strip() if col_cnc else ""
        part = None
        for cc in range(1, (col_part or 3) + 1):
            hit = re.search(r"(\d{7})", str(ws.cell(row=r, column=cc).value or ""))
            if hit:
                part = hit.group(1); break
        if not part:
            for cc in range(1, 12):
                hit = re.search(r"(\d{7})", str(ws.cell(row=r, column=cc).value or ""))
                if hit:
                    part = hit.group(1); break
        if not part or (not npv and not cnc):
            continue
        dues = parse_dates(npv, year)
        ships = [x for x in dues if x["kind"] == "ship"]
        out["rows"] += 1
        out["parts"].append({
            "part_no7": part, "np_raw": npv, "cnc_due_raw": cnc,
            "dues": dues,
            "due_date": min([x["date"] for x in ships]) if ships else None,
            "batches": len(ships),
        })
    out["order_no"] = out["order_no"] or order_no
    out["order_date"] = out["order_date"] or order_date
    out["order_due_raw"] = out["order_due_raw"] or order_due_raw
    break

print(json.dumps(out, ensure_ascii=False))
`;

export async function readOrderDue(orderNo) {
  const dir = findOrderDir(orderNo);
  if (!dir) return { order_no: orderNo, found: false, reason: '未找到订单文件夹' };
  try {
    const { stdout } = await execFileAsync(PY, ['-c', PY_SCRIPT, dir], { timeout: 25000 });
    const info = JSON.parse(stdout.trim());
    const parts = (info.parts || []).filter((p) => p.part_no7);
    const dated = parts.filter((p) => p.due_date);
    let orderLevel = null;
    if (!dated.length && info.order_due_raw) {
      const yr = Number(String(info.order_date || '2026').slice(0, 4));
      const m = [...String(info.order_due_raw).matchAll(/(\d{1,2})月(\d{1,2})日/g)]
        .map((x) => `${yr}-${String(x[1]).padStart(2, '0')}-${String(x[2]).padStart(2, '0')}`);
      if (m.length) orderLevel = m.sort()[0];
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
