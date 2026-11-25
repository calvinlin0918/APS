"""排产训练台：出题 / 收答案 / 评分 / 留痕。

用法：
  python train.py make --sheet 2026 --start 0 --days 7     # 出一道题
  python train.py answer --case 1 --file answers/me.csv --who me
  python train.py baseline --case 1 --who engine            # 用简单规则作答（基线）
  python train.py score --case 1                            # 评分
  python train.py list                                      # 看历史
"""
import argparse, csv, json, re, sqlite3, sys
from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path

BASE = Path(__file__).parent
DATA = BASE / "data"
CASES = BASE / "cases"
DB = BASE / "ledger.db"


def db():
    conn = sqlite3.connect(DB)
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS cases(
      id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, title TEXT,
      payload TEXT, truth TEXT, created_at TEXT DEFAULT (datetime('now','localtime')));
    CREATE TABLE IF NOT EXISTS answers(
      id INTEGER PRIMARY KEY AUTOINCREMENT, case_id INTEGER, who TEXT,
      payload TEXT, note TEXT, created_at TEXT DEFAULT (datetime('now','localtime')));
    CREATE TABLE IF NOT EXISTS scores(
      id INTEGER PRIMARY KEY AUTOINCREMENT, case_id INTEGER, answer_id INTEGER,
      metrics TEXT, total REAL, created_at TEXT DEFAULT (datetime('now','localtime')));
    """)
    return conn


def load_truth():
    return json.loads((DATA / "plan_truth.json").read_text(encoding="utf-8"))


PARTS_DB = Path(r"F://汽车零件管理系统//server//data//parts.db")


def load_allowed_machines():
    """零件 → 已告知/使用过的机台（生产设备管理 part_machine），作为设备白名单"""
    import sqlite3 as s3
    out = {}
    if not PARTS_DB.exists():
        return out
    conn = s3.connect(f"file:{PARTS_DB}?mode=ro", uri=True)
    for part_no, serial in conn.execute("SELECT part_no, machine_serial FROM part_machine"):
        m = re.match(r"^\s*(\d{7})", str(part_no or ""))
        if not m:
            continue
        ser = re.match(r"^\s*(\d{6,})", str(serial or ""))
        if not ser:
            continue
        out.setdefault(m.group(1), set()).add(ser.group(1))
    conn.close()
    return {k: sorted(v) for k, v in out.items()}


def seq_dates(rows, start_idx, days):
    """把「月.日」序列补全年份：遇到月份回退跨年"""
    out, year = [], 2025
    prev_m = None
    for r in rows:
        m, d = r["month"], r["day"]
        if prev_m is not None and m < prev_m:
            year += 1
        prev_m = m
        out.append(date(year, m, d))
    return out[start_idx:start_idx + days]


def parse_due(raw):
    """'3.25' / '01.30(5)' / '10.06（42）' → (month, day)"""
    m = re.search(r"(\d{1,2})\.(\d{1,2})", str(raw or ""))
    return (int(m.group(1)), int(m.group(2))) if m else None


def cmd_make(args):
    truth = load_truth()
    allowed = load_allowed_machines()
    sheet_rows = [t for t in truth if t["sheet"].startswith(args.sheet)]
    if not sheet_rows:
        sys.exit(f"没有 {args.sheet} 的数据")

    serials = []
    for t in sheet_rows:
        if t["serial"] not in serials:
            serials.append(t["serial"])
    headers = json.loads((DATA / "headers.json").read_text(encoding="utf-8"))
    sheet_name = sheet_rows[0]["sheet"]
    rows_fake = headers[sheet_name]

    # start=-1 自动挑「最忙的连续 N 天」
    if args.start < 0:
        cnt = Counter((t["month"], t["day"]) for t in sheet_rows if t["kind"] == "part")
        keys = [(r["month"], r["day"]) for r in rows_fake]
        best, best_n = 0, -1
        for s0 in range(max(1, len(keys) - args.days)):
            n = sum(cnt.get(k, 0) for k in keys[s0:s0 + args.days])
            if n > best_n:
                best, best_n = s0, n
        args.start = best
        print(f"   （自动选中数据最密的窗口：第 {best} 列，{best_n} 个单元）")

    dates = seq_dates(rows_fake, args.start, args.days)

    day_keys = [(d.month, d.day) for d in dates]
    window = [t for t in sheet_rows if (t["month"], t["day"]) in day_keys]
    truth_plan = [{"serial": t["serial"], "date": f"{t['month']}.{t['day']}", "part": t["part_no7"], "raw": t["value"]}
                  for t in window if t["kind"] == "part"]

    parts = sorted({p["part"] for p in truth_plan})
    pool = []
    for p7 in parts:
        pool.append({"part_no7": p7, "allowed_machines": allowed.get(p7, []),
                     "due": "", "due_parsed": None,
                     "note": "交期来源待定（旧总订单表已弃用）"})

    payload = {
        "code": f"{args.sheet}-{dates[0].isoformat()}-{args.days}d",
        "title": f"{dates[0].isoformat()} 起 {args.days} 天 · 机台安排（人工排产回放）",
        "window": [d.isoformat() for d in dates],
        "machines": [{"serial": s, "label": next(t["machine_label"] for t in sheet_rows if t["serial"] == s)} for s in serials],
        "orders": pool,
        "rules": {
            "one_part_per_machine_per_day": True,
            "device_whitelist": "零件只能排到生产设备管理中已告知/使用过的机台",
            "objective": "① 设备白名单内 ② 覆盖所有待排零件 ③ 减少同机相邻日切换 ④ 贴近人工安排",
            "score": {"device_compliance": 0.3, "coverage": 0.3, "changeover": 0.1, "match_human": 0.3},
        },
    }
    conn = db()
    cur = conn.execute("INSERT INTO cases(code,title,payload,truth) VALUES (?,?,?,?)",
                       (payload["code"], payload["title"], json.dumps(payload, ensure_ascii=False),
                        json.dumps(truth_plan, ensure_ascii=False)))
    conn.commit()
    cid = cur.lastrowid
    (CASES / f"case_{cid}.json").write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")

    print(f"✅ 出题 #{cid}：{payload['title']}")
    print(f"   机台 {len(payload['machines'])} 台 · 待排零件 {len(pool)} 个 · 时间窗 {args.days} 天")
    print(f"   人工实际安排 {len(truth_plan)} 个「机台×日」单元（答案已隐藏）")
    print(f"   题目文件：cases/case_{cid}.json")
    print(f"   作答格式：serial,date,part  例：1198658,1.2,1004090")


def read_answer(path):
    out = []
    with open(path, encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            out.append({"serial": str(row["serial"]).strip(),
                        "date": str(row["date"]).strip(),
                        "part": str(row["part"]).strip()})
    return out


def cmd_answer(args):
    payload = read_answer(args.file)
    conn = db()
    conn.execute("INSERT INTO answers(case_id,who,payload,note) VALUES (?,?,?,?)",
                 (args.case, args.who, json.dumps(payload, ensure_ascii=False), args.note or ""))
    conn.commit()
    print(f"已收录 {args.who} 的答案 {len(payload)} 条 → 题目 #{args.case}")


def cmd_baseline(args):
    """基线策略：按交期由早到晚，每天每台机填一个 PPAP 允许的零件（最少换线优先）"""
    conn = db()
    row = conn.execute("SELECT payload FROM cases WHERE id=?", (args.case,)).fetchone()
    if not row:
        sys.exit("题目不存在")
    p = json.loads(row[0])
    machines = [m["serial"] for m in p["machines"]]
    orders = list(p["orders"])
    ans, last = [], {}
    for mi, serial in enumerate(machines):
        for di, day in enumerate(p["window"]):
            if di * len(machines) + mi >= len(orders) * 3:
                break
            cand = [o for o in orders if not o["allowed_machines"] or serial in o["allowed_machines"]]
            if not cand:
                continue
            pick = next((o for o in cand if o["part_no7"] == last.get(serial)), cand[0])
            last[serial] = pick["part_no7"]
            ans.append({"serial": serial, "date": day[5:].replace("-", ".").lstrip("0"), "part": pick["part_no7"]})
    conn.execute("INSERT INTO answers(case_id,who,payload,note) VALUES (?,?,?,?)",
                 (args.case, args.who or "baseline", json.dumps(ans, ensure_ascii=False), "基线：交期优先+PPAP"))
    conn.commit()
    print(f"基线作答完成：{len(ans)} 条")


def cmd_score(args):
    conn = db()
    c = conn.execute("SELECT payload,truth FROM cases WHERE id=?", (args.case,)).fetchone()
    if not c:
        sys.exit("题目不存在")
    payload, truth = json.loads(c[0]), json.loads(c[1])
    answer_row = conn.execute("SELECT id,who,payload FROM answers WHERE case_id=? ORDER BY id DESC LIMIT 1",
                              (args.case,)).fetchone()
    if not answer_row:
        sys.exit("该题还没有答案")
    aid, who, ans = answer_row[0], answer_row[1], json.loads(answer_row[2])

    white = {o["part_no7"]: set(o["allowed_machines"]) for o in payload["orders"]}
    truth_set = {(t["serial"], t["date"], t["part"]) for t in truth}

    # 1) 设备合规（无白名单记录的零件不判违规，但计入"无记录"）
    bad_dev, checked_dev = [], 0
    for a in ans:
        w = white.get(a["part"])
        if not w:
            continue
        checked_dev += 1
        if a["serial"] not in w:
            bad_dev.append(a)
    dev_ok = 1 - len(bad_dev) / checked_dev if checked_dev else 0

    # 2) 覆盖度：题目要求的零件是否都被排到（防止"只做一件"刷换线分）
    required = [o["part_no7"] for o in payload["orders"]]
    covered = [p for p in required if any(a["part"] == p for a in ans)]
    coverage = len(covered) / len(required) if required else 0

    # 3) 换线：同机相邻窗口日不同零件次数（答案按机台排序）
    by_m = defaultdict(list)
    for a in ans:
        by_m[a["serial"]].append(a)
    changes = 0
    for serial, items in by_m.items():
        for i in range(1, len(items)):
            if items[i]["part"] != items[i - 1]["part"]:
                changes += 1
    max_changes = max(1, sum(len(v) - 1 for v in by_m.values()))
    change_rate = 1 - changes / max_changes

    # 4) 与人工贴合度
    hit = sum(1 for a in ans if (a["serial"], a["date"], a["part"]) in truth_set)
    match = hit / len(ans) if ans else 0

    w = payload["rules"]["score"]
    total = (dev_ok * w["device_compliance"] + coverage * w["coverage"]
             + change_rate * w["changeover"] + match * w["match_human"])
    metrics = {
        "who": who, "answers": len(ans), "truth": len(truth),
        "device_compliance": round(dev_ok, 3), "coverage": round(coverage, 3),
        "changeover_score": round(change_rate, 3), "match_human": round(match, 3),
        "violations": len(bad_dev), "changeovers": changes,
    }
    conn.execute("INSERT INTO scores(case_id,answer_id,metrics,total) VALUES (?,?,?,?)",
                 (args.case, aid, json.dumps(metrics, ensure_ascii=False), round(total, 3)))
    conn.commit()

    print(f"📊 题目 #{args.case} · 作答人 {who} · {len(ans)} 条 vs 人工 {len(truth)} 条")
    print(f"   设备合规 {dev_ok:6.1%}（权重 {w['device_compliance']}）违规 {len(bad_dev)} 条")
    print(f"   零件覆盖 {coverage:6.1%}（权重 {w['coverage']}）覆盖 {len(covered)}/{len(required)}")
    print(f"   换线得分 {change_rate:6.1%}（权重 {w['changeover']}）换线 {changes} 次")
    print(f"   贴合人工 {match:6.1%}（权重 {w['match_human']}）命中 {hit} 条")
    print(f"   综合得分 {total:6.1%}")


def cmd_list(args):
    conn = db()
    for r in conn.execute("""
      SELECT c.id, c.title, COUNT(a.id) answers,
             (SELECT ROUND(total,3) FROM scores s WHERE s.case_id=c.id ORDER BY s.id DESC LIMIT 1) last_total
      FROM cases c LEFT JOIN answers a ON a.case_id=c.id GROUP BY c.id ORDER BY c.id DESC"""):
        print(f"#{r[0]}  {r[1]}  答案 {r[2]} 份  最近得分 {r[3] if r[3] is not None else '—'}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    m = sub.add_parser("make"); m.add_argument("--sheet", default="2026"); m.add_argument("--start", type=int, default=-1); m.add_argument("--days", type=int, default=7)
    a = sub.add_parser("answer"); a.add_argument("--case", type=int, required=True); a.add_argument("--file", required=True); a.add_argument("--who", default="me"); a.add_argument("--note")
    b = sub.add_parser("baseline"); b.add_argument("--case", type=int, required=True); b.add_argument("--who", default="baseline")
    s = sub.add_parser("score"); s.add_argument("--case", type=int, required=True)
    l = sub.add_parser("list")
    args = ap.parse_args()
    {"make": cmd_make, "answer": cmd_answer, "baseline": cmd_baseline, "score": cmd_score, "list": cmd_list}[args.cmd](args)
