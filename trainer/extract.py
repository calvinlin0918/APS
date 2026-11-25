"""从人工排产表抽取训练用真值：上机安排(机台×日期×零件)、总订单(交期)、PPAP 设备清单。"""
import csv, json, re, sys
from pathlib import Path
import openpyxl

SRC = Path(r"F:/理信资料库/04生产部/生产计划/批量件排产表..xlsx")
OUT = Path(__file__).parent / "data"
OUT.mkdir(exist_ok=True)


def norm_part(v):
    """零件号归一：1004431 / 4431（车间简写，补 100 前缀）/ 带后缀的全串"""
    s = str(v or "").strip()
    m = re.match(r"^(1\d{6})", s)
    if m:
        return m.group(1)
    m = re.match(r"^(\d{4})$", s)
    if m:
        return "100" + m.group(1)
    return None


def parse_plan_sheet(ws, has_date_row):
    """上机安排：行=机台，列=日期，值=零件号或'清洁'"""
    rows = list(ws.iter_rows(values_only=True))
    head = rows[has_date_row] if has_date_row < len(rows) else []
    dates = []
    for c in head[1:]:
        s = str(c or "").strip()
        m = re.match(r"^(\d{1,2})\.(\d{1,2})$", s)
        dates.append((int(m.group(1)), int(m.group(2))) if m else None)

    out = []
    for r in rows[has_date_row + 1:]:
        if not r or not r[0]:
            continue
        label = str(r[0]).strip()
        m = re.search(r"(\d{7})", label)
        if not m:
            continue
        serial = m.group(1)
        for idx, cell in enumerate(r[1:1 + len(dates)]):
            if idx >= len(dates) or not dates[idx]:
                continue
            val = str(cell or "").strip()
            if not val:
                continue
            month, day = dates[idx]
            part = norm_part(val)
            out.append({
                "serial": serial, "machine_label": label,
                "month": month, "day": day,
                "value": val, "part_no7": part,
                "kind": "part" if part else ("clean" if "清洁" in val else "other"),
            })
    return out, [d for d in dates]


def main():
    wb = openpyxl.load_workbook(SRC, data_only=True, read_only=True)
    plan, headers = [], {}
    for name, date_row in [("2026年小厂上机安排 ", 2), ("2025年小厂上机安排", 0)]:
        if name in wb.sheetnames:
            rows, dates = parse_plan_sheet(wb[name], date_row)
            for r in rows:
                r["sheet"] = name.strip()
            plan.extend(rows)
            hdrs = []
            for it in dates:
                if it:
                    hdrs.append({"month": it[0], "day": it[1]})
            headers[name.strip()] = hdrs

    # 搬厂后生产计划：设备编号 / 设备类型 / 日期
    if "搬厂后生产计划" in wb.sheetnames:
        ws = wb["搬厂后生产计划"]
        rows = list(ws.iter_rows(values_only=True))
        head = rows[1] if len(rows) > 1 else []
        dates = []
        for c in head[2:]:
            m = re.match(r"^(\d{1,2})\.(\d{1,2})$", str(c or "").strip())
            dates.append((int(m.group(1)), int(m.group(2))) if m else None)
        for r in rows[2:]:
            serial = re.sub(r"\D", "", str(r[0] or ""))
            if len(serial) < 6:
                continue
            for idx, cell in enumerate(r[2:2 + len(dates)]):
                if idx >= len(dates) or not dates[idx]:
                    continue
                val = str(cell or "").strip()
                if not val:
                    continue
                month, day = dates[idx]
                plan.append({"serial": serial, "machine_label": str(r[1] or ""),
                             "month": month, "day": day, "value": val,
                             "part_no7": norm_part(val),
                             "kind": "part" if norm_part(val) else "other",
                             "sheet": "搬厂后生产计划"})

    # 总订单：零件号 → 多次下单(订单号-序号, CNC交期)
    orders = []
    for name in ["26总订单 ", "25总订单"]:
        if name not in wb.sheetnames:
            continue
        ws = wb[name]
        rows = list(ws.iter_rows(values_only=True))
        for r in rows[2:]:
            p7 = norm_part(r[1] if len(r) > 1 else None)
            if not p7:
                continue
            for i in range(3, len(r) - 1, 2):
                ono = r[i]
                due = r[i + 1] if i + 1 < len(r) else None
                if not ono:
                    continue
                orders.append({"sheet": name.strip(), "part_no7": p7,
                               "order_line": str(ono).strip(),
                               "due_raw": str(due).strip() if due else ""})

    # PPAP 设备
    ppap = {}
    if "已通过PPAP的设备详情" in wb.sheetnames:
        ws = wb["已通过PPAP的设备详情"]
        for r in list(ws.iter_rows(values_only=True))[2:]:
            p7 = norm_part(r[1] if len(r) > 1 else None)
            if not p7:
                continue
            devs = [re.sub(r"\D", "", str(x)) for x in r[3:] if x]
            ppap[p7] = [d for d in devs if len(d) >= 6]

    (OUT / "plan_truth.json").write_text(json.dumps(plan, ensure_ascii=False, indent=1), encoding="utf-8")
    (OUT / "orders.json").write_text(json.dumps(orders, ensure_ascii=False, indent=1), encoding="utf-8")
    (OUT / "headers.json").write_text(json.dumps(headers, ensure_ascii=False), encoding="utf-8")
    (OUT / "ppap.json").write_text(json.dumps(ppap, ensure_ascii=False, indent=1), encoding="utf-8")

    with (OUT / "plan_truth.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(plan[0].keys()))
        w.writeheader(); w.writerows(plan)

    from collections import Counter
    print(f"上机记录 {len(plan)} 条（零件 {sum(1 for p in plan if p['kind']=='part')} / 清洁 {sum(1 for p in plan if p['kind']=='clean')}）")
    print(f"机台 {len(set(p['serial'] for p in plan))} 台")
    print(f"订单行 {len(orders)} 条，涉及零件 {len(set(o['part_no7'] for o in orders))} 个")
    print(f"PPAP 零件 {len(ppap)} 个，平均 {sum(len(v) for v in ppap.values())/max(len(ppap),1):.1f} 台/件")
    print("上机最多的零件:", Counter(p['part_no7'] for p in plan if p['part_no7']).most_common(5))


if __name__ == "__main__":
    main()
