#!/usr/bin/env python3
"""A1 会话耗时统计（零成本，只读 Codex 会话记录）

用法：
    python3 a1-耗时统计.py                          # 全部日期里含 a1.art 的会话
    python3 a1-耗时统计.py --since 2026-11-20       # 只算 11-20 及以后
    python3 a1-耗时统计.py --since 11-20 --until 11-20
    python3 a1-耗时统计.py --session 13-27          # 文件名含该片段（不强求 a1.art）
    python3 a1-耗时统计.py --all                    # 连不涉 A1 的会话也算（口径会混）
    python3 a1-耗时统计.py --case /绝对路径/任务与状态.json --json

口径与限制（务必连同数字一起看）：
    每轮时长 = event_msg/task_complete.duration_ms
    每步耗时 = 同一 call_id 的 function_call → function_call_output 时间差
    "均摊每步" = 总时长 / 工具调用数，只是一个比值，**不能**换算成"少一次调用就省这么多秒"。
    会话只有在出现过 a1.art 时才计入，会话内可能混有讨论、整理文件等非 A1 工作；
    生成/精绘的等待没有单独拆分，因此本脚本只能回答"工具执行占多少"，
    不能回答"其余时间都是在思考"。

案例模式可读指定案例和执行跟踪；所有模式均不联网、不修改文件。
"""
import argparse, collections, datetime, glob, json, os, re
from pathlib import Path

ROOT = os.path.expanduser("~/.codex/sessions")
DATE_RE = re.compile(r"rollout-(\d{4}-\d{2}-\d{2})T")


def ts(s):
    try:
        return datetime.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def session_date(path):
    m = DATE_RE.search(os.path.basename(path))
    if m:
        return m.group(1)
    parts = path.split(os.sep)          # .../2026/11/20/rollout-...
    if len(parts) >= 4 and parts[-4].isdigit() and parts[-3].isdigit() and parts[-2].isdigit():
        return f"{parts[-4]}-{parts[-3]}-{parts[-2]}"
    return None


def norm_day(s):
    """接受 11-20 或 2026-11-20。"""
    s = s.strip()
    return s if len(s) == 10 else f"2026-{s}"


def read_rows(path):
    with open(path, errors="replace") as stream:
        for line in stream:
            try:
                yield json.loads(line)
            except ValueError:
                continue  # 忽略正在写入的末行及损坏行。


def instant(value):
    """数字为Unix毫秒；ISO时间必须含时区。"""
    if isinstance(value, (int, float)):
        return value / 1000
    parsed = datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("起止时间必须含时区，例如2026-11-20T15:02:13.281+08:00")
    return parsed.timestamp()


def case_report(case_path, log_path=None, start=None, end=None, trace_path=None):
    case_path = Path(case_path)
    if case_path.is_dir():
        case_path = case_path / '任务与状态.json'
    case = json.loads(case_path.read_text())
    previous = case.get("metrics", {})
    start_value = start or case.get("receivedAt") or previous.get("接单时间")
    end_value = end or case.get("publishedVerifiedAt")
    if start_value is None or end_value is None:
        raise ValueError("缺少receivedAt/publishedVerifiedAt；请提供--start和--end，不推测时间")
    begin, finish = instant(start_value), instant(end_value)
    if finish < begin:
        raise ValueError("结束时间早于开始时间")
    log_path = log_path or case.get("sessionLog") or previous.get("统计来源")
    if not log_path:
        raise ValueError("缺少会话日志；请提供--log或在案例记录sessionLog")
    rows = list(read_rows(log_path))
    calls, completed, token_points = [], {}, []
    for row in rows:
        timestamp = ts(row.get("timestamp", ""))
        if timestamp is None:
            continue
        payload = row.get("payload") or {}
        kind = payload.get("type")
        if row.get("type") == "response_item":
            if kind in ("function_call_output", "custom_tool_call_output"):
                completed[payload.get("call_id")] = timestamp
            if begin <= timestamp <= finish and kind in ("function_call", "custom_tool_call"):
                calls.append((timestamp, payload))
        if row.get("type") == "event_msg" and kind == "token_count":
            usage = (payload.get("info") or {}).get("total_token_usage")
            if usage and timestamp <= finish:
                token_points.append((timestamp, usage))
    durations = []
    for timestamp, payload in calls:
        done = completed.get(payload.get("call_id"))
        if done is not None and timestamp <= done <= finish:
            durations.append(done - timestamp)
    # 统计外层明确的CUA调用，不把exec字符串提到工具名算成执行。
    cua_calls = [p for _, p in calls if p.get("name") in
                 ("js", "mcp__cua_repl.js", "mcp__cua_repl__js")]
    macros = [m for m in case.get("stats", {}).get("macros", [])
              if m.get("时间戳", {}).get("开始") is not None
              and begin <= instant(m["时间戳"]["开始"]) <= finish]
    before = [point for point in token_points if point[0] < begin]
    after = [point for point in token_points if begin <= point[0] <= finish]
    token_delta = None
    token_note = "缺少累计用量基线或窗口内记录，不估算token节省"
    first_user = next((ts(r.get("timestamp", "")) for r in rows
                       if r.get("type") == "response_item"
                       and (r.get("payload") or {}).get("role") == "user"), None)
    if after and (before or (first_user is not None and begin <= first_user <= finish)):
        baseline = before[-1][1] if before else {}
        keys = ("input_tokens", "cached_input_tokens", "output_tokens", "total_tokens")
        values = {k: after[-1][1].get(k, 0) - baseline.get(k, 0) for k in keys}
        sequence = ([before[-1]] if before else []) + after
        reset = any(any(b[1].get(k, 0) < a[1].get(k, 0) for k in keys)
                    for a, b in zip(sequence, sequence[1:]))
        if not reset and all(v >= 0 for v in values.values()):
            token_delta = values
            token_note = "累计用量差值；末次记录可能早于终点。输入含缓存输入，不等于上下文长度或节省量"
    trace = {"ax_reads": None, "phases": None, "note": "未提供执行跟踪，不从代码文本推算AX次数"}
    trace_path = trace_path or case.get("executionTrace")
    if trace_path:
        events = [r for r in read_rows(trace_path) if isinstance(r.get("at"), (int, float))
                  and begin <= r["at"] / 1000 <= finish]
        starts, phases, opened = {}, [], []
        for event in events:
            phase = event.get('phase')
            kind = event.get('event')
            identity = (event.get('item'), phase)
            if kind == 'phase_start':
                if identity in starts:
                    phases.append({'phase':phase, 'seconds':None, 'note':'前次起点未闭合', 'steps':starts[identity]['steps']})
                    opened.remove(identity)
                starts[identity] = {'at':event['at'], 'steps':0, 'ax_reads':0, 'item':event.get('item')}
                opened.append(identity)
            elif kind in ('ax_complete','step_end') and opened:
                current = starts[opened[-1]]
                current['ax_reads' if kind == 'ax_complete' else 'steps'] += 1
            elif kind == 'phase_end':
                beginning = starts.pop(identity, None)
                if identity in opened:
                    opened.remove(identity)
                elapsed = (event['at'] - beginning['at']) / 1000 if beginning is not None else None
                phases.append({'phase':phase, 'item':event.get('item'),
                    'seconds':round(elapsed,3) if elapsed is not None and elapsed >= 0 else None,
                    'steps':beginning['steps'] if beginning else None,
                    'ax_reads':beginning['ax_reads'] if beginning else None})
        phases.extend({'phase':phase,'item':item,'seconds':None,'steps':data['steps'],'ax_reads':data['ax_reads'],
                       'note':'缺少阶段结束标记'} for (item,phase),data in starts.items())
        summary=[]
        for n in range(1,9):
            name=f'G{n}'; entries=[p for p in phases if p['phase']==name]
            summary.append({'phase':name,'seconds':round(sum(p['seconds'] for p in entries),3)
                            if entries and all(p['seconds'] is not None for p in entries) else None,
                            'steps':sum(p['steps'] for p in entries) if entries and all(p['steps'] is not None for p in entries) else None,
                            'ax_reads':sum(p.get('ax_reads') or 0 for p in entries) if entries else None})
        trace = {'ax_reads':sum(r.get('event') == 'ax_complete' for r in events),
                 'events':len(events),'phases':phases,'phase_summary':summary,
                 'note':'AX归入最近未关闭阶段；缺起止不补造，steps仅计step_end'}
    local = datetime.timezone(datetime.timedelta(hours=8))
    iso = lambda value: datetime.datetime.fromtimestamp(value, local).isoformat()
    report = {"scope": "接单至发布详情核验", "start": iso(begin), "end": iso(finish),
              "wall_seconds": round(finish - begin, 3), "tool_calls": len(calls),
              "cua_calls": len(cua_calls), "paired_completed_calls": len(durations),
              "tool_seconds_sum": round(sum(durations), 3),
              "macros": [{"name": m.get("宏"), "ok": m.get("ok"),
                          "seconds": round((m["时间戳"]["结束"] - m["时间戳"]["开始"]) / 1000, 3),
                          "error": m.get("异常")} for m in macros],
              "rework": case.get("rework"), "trace": trace,
              "token_usage_delta": token_delta, "token_note": token_note,
              "sources": {"case": str(case_path), "log": str(log_path), "trace": trace_path},
              "limitations": ["缺少分段起止时不补造G1-G8时长；缺失配对不按零耗时处理",
                              "并行调用耗时之和可能重叠，不能当成独占或思考耗时",
                              "宏失败及核验重试次数不等于重生、重精绘或重发布次数"]}
    records = case.get('items') or case.get('results') or [case]
    required = ['index','title','shortCode','detailUrl','publishParams','publishedVerifiedAt','screenshots','rework','credits','traceStatus']
    missing=[]
    for i,record in enumerate(records,1):
        fields=[key for key in required if record.get(key) is None]
        for parent,children in [('rework',['count','reasons']),('credits',['before','after','delta','source'])]:
            fields.extend(parent+'.'+key for key in children if (record.get(parent) or {}).get(key) is None)
        if fields: missing.append({'index':record.get('index',i),'fields':fields})
    counts=[(r.get('rework') or {}).get('count') for r in records]
    credits=[r.get('credits') or {} for r in records]
    report['summary']={'wall_seconds':report['wall_seconds'],
        'rework_count':sum(counts) if all(isinstance(c,int) for c in counts) else None,
        'credits_delta':sum(c['delta'] for c in credits) if all(isinstance(c.get('delta'),(int,float)) and c.get('source')=='balance+consumption_verified' for c in credits) else None}
    report['missing_fields']=missing
    if case.get("deliveredAt") is not None:
        delivery = instant(case["deliveredAt"])
        if delivery < finish:
            raise ValueError("deliveredAt早于发布核验时间")
        report["post_publish_delivery_seconds"] = round(delivery - finish, 3)
    return report


def analyze(path):
    turns, calls, opened, durs = [], 0, {}, []
    names = collections.Counter()
    a1 = 0
    for line in open(path, errors="ignore"):
        if "a1.art" in line:
            a1 += 1
        try:
            d = json.loads(line)
        except Exception:
            continue
        p = d.get("payload") or {}
        t = d.get("type")
        now = ts(d.get("timestamp") or "")
        if t == "event_msg" and p.get("type") == "task_complete":
            turns.append(p.get("duration_ms") or 0)
        if t == "response_item" and p.get("type") in ("function_call", "custom_tool_call"):
            calls += 1
            names[p.get("name")] += 1
            opened[p.get("call_id")] = now
        if t == "response_item" and p.get("type") in ("function_call_output", "custom_tool_call_output"):
            st = opened.pop(p.get("call_id"), None)
            if st and now:
                durs.append(now - st)
    return dict(file=os.path.basename(path), date=session_date(path), a1=a1,
                turns=len(turns), calls=calls, minutes=sum(turns) / 60000,
                durs=durs, names=names)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", default=None, help="起始日期，MM-DD 或 YYYY-MM-DD")
    ap.add_argument("--until", default=None, help="截止日期，MM-DD 或 YYYY-MM-DD")
    ap.add_argument("--session", default=None, help="文件名片段过滤")
    ap.add_argument("--all", action="store_true", help="不过滤 a1.art")
    ap.add_argument("--case", help="按任务与状态.json统计接单至发布核验；只读")
    ap.add_argument("--log", help="案例对应的rollout JSONL")
    ap.add_argument("--start", help="接单ISO时间，必须含时区")
    ap.add_argument("--end", help="发布核验ISO时间，必须含时区")
    ap.add_argument("--trace", help="实际执行跟踪JSONL；不从代码推算AX次数")
    ap.add_argument("--json", action="store_true", help="案例模式输出JSON")
    a = ap.parse_args()
    if a.case:
        try:
            report = case_report(a.case, a.log, a.start, a.end, a.trace)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            ap.error(str(exc))
        if a.json:
            print(json.dumps(report, ensure_ascii=False, indent=2))
        else:
            print(f"口径={report['scope']} 起={report['start']} 止={report['end']}")
            print(f"墙钟={report['wall_seconds']:.3f}s 工具调用={report['tool_calls']} CUA调用={report['cua_calls']}")
            print(f"宏调用={len(report['macros'])} 返工={report['rework']} AX={report['trace']['ax_reads']}")
            print('本单总耗时(s) | 返工次数 | 积分消耗')
            summary=report['summary']
            print(f"{summary['wall_seconds']} | {summary['rework_count']} | {summary['credits_delta']}")
            print('阶段耗时表：阶段 | 耗时(s) | 步数 | AX')
            for phase in report['trace'].get('phase_summary') or [{'phase':f'G{i}','seconds':None,'steps':None,'ax_reads':None} for i in range(1,9)]:
                print(f"{phase['phase']} | {phase['seconds']} | {phase['steps']} | {phase['ax_reads']}")
            for missing in report['missing_fields']:
                print('\033[31m缺字段/未确认：'+str(missing)+'\033[0m')
            print(report['trace']['note'])
            print(report['token_note'])
            for note in report['limitations']:
                print('限制：' + note)
        return
    if any((a.log, a.start, a.end, a.trace, a.json)):
        ap.error("--log/--start/--end/--trace/--json须与--case一起使用")

    since = norm_day(a.since) if a.since else None
    until = norm_day(a.until) if a.until else None

    files = sorted(glob.glob(os.path.join(ROOT, "**", "rollout-*.jsonl"), recursive=True))
    picked = []
    for f in files:
        d = session_date(f)
        if not d:
            continue
        if since and d < since:
            continue
        if until and d > until:
            continue
        if a.session and a.session not in os.path.basename(f):
            continue
        picked.append(f)

    rows = []
    for f in picked:
        r = analyze(f)
        if a.all or r["a1"] or a.session:
            rows.append(r)
    if not rows:
        print("没有匹配的会话")
        return

    allmin = sum(r["minutes"] for r in rows)
    allcalls = sum(r["calls"] for r in rows)
    allturns = sum(r["turns"] for r in rows)
    durs = sorted(d for r in rows for d in r["durs"])
    tool_min = sum(durs) / 60.0
    q = (lambda p: durs[min(len(durs) - 1, int(len(durs) * p))]) if durs else (lambda p: 0)

    span = f"{rows[0]['date']}~{rows[-1]['date']}" if rows else "-"
    print(f"日期范围={span}  会话={len(rows)}  轮={allturns}  工具调用={allcalls}  总时长={allmin:.1f}分")
    print(f"比值 总时长/工具调用={allmin*60/max(1,allcalls):.1f}s（仅比值，不等于可节省时间）")
    print(f"比值 总时长/轮={allmin/max(1,allturns):.2f}分")
    print(f"工具执行合计={tool_min:.1f}分  占会话时长={tool_min/max(1e-9,allmin)*100:.1f}%  (配对数={len(durs)})")
    print(f"工具耗时 中位={q(.5):.2f}s p90={q(.9):.2f}s p99={q(.99):.2f}s max={durs[-1] if durs else 0:.1f}s")
    print("\n注意：会话只要出现过 a1.art 即计入，含非 A1 工作与生成等待，占比不等于思考占比。")
    print("\n== 逐会话（按调用数降序）")
    for r in sorted(rows, key=lambda x: -x["calls"]):
        print(f"{r['date']} {r['file'][:44]:44s} a1={r['a1']:3d} 轮={r['turns']:2d} "
              f"调用={r['calls']:4d} 时长={r['minutes']:6.1f}分")


if __name__ == "__main__":
    main()
