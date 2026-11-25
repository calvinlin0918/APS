"""从受控资料库的订单文件夹解析交期。

用法：python due_extract.py <订单文件夹>
输出：JSON {file, order_no, order_date, order_due_raw, parts:[{part_no7, due_date, dues, batches}], rows}
"""
import glob
import json
import os
import re
import sys
import datetime

import openpyxl

ROW_RE = re.compile(r"(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日\s*(提货|出货|交货|发货)")
BOOK_RE = re.compile(r"(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日\s*预约")
PART_RE = re.compile(r"(\d{7})")


def pick_file(folder):
    for pat in ("*生产单*.xlsx", "*生产进度表*.xlsx", "*.xlsx"):
        hits = sorted(glob.glob(os.path.join(folder, pat)))
        hits = [h for h in hits if not os.path.basename(h).startswith("~$")]
        if hits:
            return hits[-1]
    return None


def fix_year(d, order_date):
    """交期必须晚于下单日：早于下单日则视为跨年（+1 年）"""
    if not order_date:
        return d
    try:
        dd = datetime.date.fromisoformat(d)
        od = datetime.date.fromisoformat(order_date[:10])
    except Exception:
        return d
    return (dd.replace(year=dd.year + 1)).isoformat() if dd < od else d


def main(folder):
    out = {"dir": folder, "file": None, "order_no": None, "order_date": None,
           "order_due_raw": None, "parts": [], "rows": 0}
    f = pick_file(folder)
    if not f:
        print(json.dumps(out, ensure_ascii=False))
        return
    out["file"] = os.path.basename(f)

    wb = openpyxl.load_workbook(f, data_only=True)
    for ws in wb.worksheets:
        order_no = order_date = order_due_raw = None
        for row in ws.iter_rows(min_row=1, max_row=40, max_col=30):
            for c in row:
                v = str(c.value or "").strip()
                if not v:
                    continue
                nxt = ws.cell(row=c.row, column=c.column + 1).value
                if v in ("订单号", "订单编号"):
                    order_no = str(nxt or "").strip()
                elif v in ("下单日期", "订单日期"):
                    if isinstance(nxt, (datetime.date, datetime.datetime)):
                        order_date = nxt.strftime("%Y-%m-%d")
                    elif nxt:
                        order_date = str(nxt)[:10]
                elif ("出货时间" in v or "交货期" in v or v == "交期") and isinstance(nxt, str) and nxt.strip():
                    order_due_raw = nxt.strip()

        if order_no and not out["order_no"]:
            out["order_no"] = order_no
        if order_date and not out["order_date"]:
            out["order_date"] = order_date
        if order_due_raw and not out["order_due_raw"]:
            out["order_due_raw"] = order_due_raw

        year = int((order_date or out["order_date"] or "2026")[:4])
        for r in range(1, ws.max_row + 1):
            vals = [str(ws.cell(row=r, column=cc).value or "").strip()
                    for cc in range(1, min(ws.max_column, 30) + 1)]
            part = None
            for v in vals[:8]:
                m = PART_RE.search(v)
                if m:
                    part = m.group(1)
                    break
            if not part:
                continue
            ships, books = [], []
            for v in vals:
                if not v:
                    continue
                for m in ROW_RE.finditer(v):
                    yy = int(m.group(1)) if m.group(1) else year
                    ships.append("%04d-%02d-%02d" % (yy, int(m.group(2)), int(m.group(3))))
                for m in BOOK_RE.finditer(v):
                    yy = int(m.group(1)) if m.group(1) else year
                    books.append("%04d-%02d-%02d" % (yy, int(m.group(2)), int(m.group(3))))
            if not ships and not books:
                continue
            od = out["order_date"] or order_date
            ships = sorted({fix_year(d, od) for d in ships})
            books = sorted({fix_year(d, od) for d in books})
            out["rows"] += 1
            out["parts"].append({
                "part_no7": part,
                "dues": ([{"date": d, "kind": "ship"} for d in ships]
                         + [{"date": d, "kind": "book"} for d in books]),
                "due_date": min(ships) if ships else None,
                "batches": len(ships),
            })

    # 同一零件多行时取最早交期
    merged = {}
    for p in out["parts"]:
        k = p["part_no7"]
        if k not in merged:
            merged[k] = dict(p)
        else:
            cur = merged[k]
            cur["batches"] += p["batches"]
            if p["due_date"] and (not cur["due_date"] or p["due_date"] < cur["due_date"]):
                cur["due_date"] = p["due_date"]
    out["parts"] = list(merged.values())

    # 订单级兜底：优先"提货/出货"语义
    if not any(p["due_date"] for p in out["parts"]) and out["order_due_raw"]:
        raw = out["order_due_raw"]
        yr = int((out["order_date"] or "2026")[:4])
        ships = []
        for m in ROW_RE.finditer(raw):
            yy = int(m.group(1)) if m.group(1) else yr
            ships.append("%04d-%02d-%02d" % (yy, int(m.group(2)), int(m.group(3))))
        out["order_level_due"] = min(ships) if ships else None

    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1])
