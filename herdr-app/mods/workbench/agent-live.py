#!/usr/bin/env python3
"""What each running agent in this Herdr is doing now, for the sidebar's agent rows.

  agent-live.py               JSON { terminals: { <address>: info } } for every live Claude Code and Codex terminal
  agent-live.py follow <file> print a task's output or a subagent's transcript as it grows (for a peek)

info: agent, session, model, effort, ctx (percent), tokens, window, replyAt (ms), cacheUntil (ms), tasks.
A task: kind (subagent, shell, monitor, cron, wakeup), id, title, started (ms), status (working, idle),
at (ms, a wakeup's time), schedule (a cron's), file (what follow shows).

Claude: ~/.claude/sessions/<pid>.json says which process runs which session; HC_TERMINAL_ID in its
environment says which terminal. Model, effort, context and cache come from the session's status line
(data/agents-live/<id>.json, written by ~/.claude/hooks/usage-writer.py), else from its transcript.
Background work is read from the transcript, only the bytes added since the last run (a state file
per session in ~/.cache/herdr-sidebar). Codex: the rollout file each codex process has open.
Only reads, except its own state files. HOME can point elsewhere (tests).
"""
import calendar
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import time

HOME = os.path.expanduser("~")
APP = os.environ.get("HERDR_APP_HOME") or f"{HOME}/.config/herdr-app"
STATE = os.environ.get("AGENT_LIVE_STATE") or f"{HOME}/.cache/herdr-sidebar"
VERSION = 2
SLICE = 32 * 1024 * 1024
STALE_SUBAGENT = 600  # s without a write: a subagent left behind, not one that runs
WINDOWS = {"opus": 1000000, "sonnet": 1000000, "haiku": 200000, "fable": 1000000}


def now_ms():
    return int(time.time() * 1000)


def iso_ms(text):
    """2026-12-19T23:22:11.215Z -> ms since the epoch (transcripts write UTC)."""
    m = re.match(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d+)?", text or "")
    if not m:
        return None
    return calendar.timegm(time.strptime(m.group(1), "%Y-%m-%dT%H:%M:%S")) * 1000 + int(float(m.group(2) or 0) * 1000)


def read_json(path):
    try:
        with open(path) as h:
            return json.load(h)
    except (OSError, ValueError):
        return None


def environments(pids):
    """pid -> HC_TERMINAL_ID of each process, from one ps run."""
    if not pids:
        return {}
    out = subprocess.run(["ps", "eww", "-o", "pid=,command=", "-p", ",".join(map(str, pids))], capture_output=True, text=True, errors="replace").stdout
    found = {}
    for line in out.splitlines():
        pid, _, rest = line.strip().partition(" ")
        m = re.search(r"\bHC_TERMINAL_ID=(\S+)", rest)
        if m and pid.isdigit():
            found[int(pid)] = m.group(1)
    return found


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except (OSError, TypeError):
        return False


def model_name(mid):
    """claude-opus-5-5 -> Opus 5.5; gpt-6.1-sol stays as it is."""
    m = re.match(r"claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$", mid or "")
    if not m:
        if re.match(r"gpt-", mid or ""):  # as Codex writes it: gpt-6.3-astra -> GPT-6.3-Astra
            return "GPT-" + "-".join(w.capitalize() for w in mid[4:].split("-"))
        return mid
    return f"{m.group(1).capitalize()} {m.group(2)}{'.' + m.group(3) if m.group(3) else ''}"


# ---- a transcript's tail: the last reply and its usage

def tail_lines(path, size=1024 * 1024):
    try:
        with open(path, "rb") as h:
            h.seek(0, 2)
            end = h.tell()
            h.seek(max(0, end - size))
            data = h.read()
    except OSError:
        return []
    lines = data.split(b"\n")
    return lines[1:] if end > size else lines


def last_reply(path):
    """(timestamp ms, model id, usage) of the newest main-chain reply."""
    for line in reversed(tail_lines(path)):
        if b'"type":"assistant"' not in line or b'"usage"' not in line or b'"isSidechain":true' in line:
            continue
        try:
            d = json.loads(line)
        except ValueError:
            continue
        msg = d.get("message") or {}
        if d.get("type") == "assistant" and msg.get("usage"):
            return iso_ms(d.get("timestamp")), msg.get("model"), msg["usage"]
    return None, None, None


def reply_text(path):
    """The words of the newest main-chain answer."""
    for line in reversed(tail_lines(path, 4 * 1024 * 1024)):
        if b'"type":"assistant"' not in line or b'"isSidechain":true' in line:
            continue
        try:
            d = json.loads(line)
        except ValueError:
            continue
        words = [c.get("text", "") for c in (d.get("message") or {}).get("content") or [] if isinstance(c, dict) and c.get("type") == "text"]
        if d.get("type") == "assistant" and "".join(words).strip():
            return "\n".join(words).strip()
    return ""


# ---- background work: read incrementally

USE_NAMES = {"Bash", "Monitor", "CronCreate", "CronDelete", "ScheduleWakeup"}
MARKS = (b"toolUseResult", b"<task-id>", b"Successfully stopped task", b'"name":"Bash"', b'"name":"Monitor"', b'"name":"CronCreate"',
         b'"name":"CronDelete"', b'"name":"ScheduleWakeup"')


def fresh_state(head):
    return {"v": VERSION, "head": head, "off": 0, "uses": {}, "tasks": {}, "ended": [], "deleted": [], "wake": None}


def first_lines_hash(path):
    try:
        with open(path, "rb") as h:
            return hashlib.sha1(h.read(4096)).hexdigest()
    except OSError:
        return None


def title_of(use):
    i = use or {}
    return one_line(i.get("description") or i.get("command") or i.get("prompt") or i.get("reason") or "")


def one_line(text, limit=120):
    return " ".join(str(text).split())[:limit]


def read_line(st, line):
    if line[:200].find(b'"type":"api-request-blob"') >= 0 or not any(m in line for m in MARKS):
        return
    ended = []
    if b"<task-id>" in line and b"<status>" in line:
        # Each notice on its own: one line can carry several, and a status further on belongs to its own task.
        for block in line.split(b"<task-notification>")[1:]:
            block = block.split(b"</task-notification>")[0]
            m = re.search(rb"<task-id>([A-Za-z0-9]+)</task-id>", block)
            if m and b"<status>" in block:
                ended.append(m.group(1).decode())
    ended += [t.decode() for t in re.findall(rb"Successfully stopped task:? ([A-Za-z0-9]+)", line)]
    for tid in ended:
        st["tasks"].pop(tid, None)
        st["ended"].append(tid)
    try:
        d = json.loads(line)
    except ValueError:
        return
    if not isinstance(d, dict):
        return
    if d.get("type") == "assistant":
        for c in (d.get("message") or {}).get("content") or []:
            if not isinstance(c, dict) or c.get("type") != "tool_use" or c.get("name") not in USE_NAMES:
                continue
            i = c.get("input") or {}
            if c["name"] == "CronDelete" and i.get("id"):
                st["deleted"].append(i["id"])
            st["uses"][c.get("id")] = {"n": c["name"], "t": title_of(i)}
    elif d.get("type") == "user" and isinstance(d.get("toolUseResult"), dict):
        r = d["toolUseResult"]
        content = (d.get("message") or {}).get("content")
        key = content[0].get("tool_use_id") if isinstance(content, list) and content and isinstance(content[0], dict) else None
        use = st["uses"].pop(key, None) or {}
        at = iso_ms(d.get("timestamp")) or now_ms()
        if r.get("backgroundTaskId"):
            st["tasks"][r["backgroundTaskId"]] = {"kind": "shell", "title": use.get("t") or "Background command", "started": at, "file": r.get("backgroundOutputPath")}
        elif r.get("taskId") and use.get("n") == "Monitor":
            folder = next((os.path.dirname(t["file"]) for t in st["tasks"].values() if t.get("file")), None)
            st["tasks"][r["taskId"]] = {"kind": "monitor", "title": use.get("t") or "Monitor", "started": at,
                                        "until": None if r.get("persistent") else at + int(r.get("timeoutMs") or 300000),
                                        "file": f"{folder}/{r['taskId']}.output" if folder else None}
        elif r.get("scheduledFor") and use.get("n") == "ScheduleWakeup":
            st["tasks"].pop(st.get("wake") or "", None)
            st["wake"] = key
            st["tasks"][key] = {"kind": "wakeup", "title": use.get("t") or "Wakeup", "started": at, "at": int(r["scheduledFor"])}
        elif r.get("humanSchedule") and r.get("id"):
            st["tasks"][r["id"]] = {"kind": "cron", "title": use.get("t") or "Scheduled prompt", "started": at, "schedule": r["humanSchedule"],
                                    "recurring": bool(r.get("recurring")), "next": r.get("nextFireAt"), "durable": bool(r.get("durable"))}


def background(path, sid):
    os.makedirs(STATE, exist_ok=True)
    spot = f"{STATE}/{sid}.json"
    head = first_lines_hash(path)
    st = read_json(spot)
    try:
        size = os.path.getsize(path)
    except OSError:
        return {}
    if not isinstance(st, dict) or st.get("v") != VERSION or st.get("head") != head or st.get("off", 0) > size:
        st = fresh_state(head)
    started = time.time()
    while st["off"] < size and time.time() - started < 5:  # a huge first read goes on at the next run
        with open(path, "rb") as h:
            h.seek(st["off"])
            data = h.read(min(SLICE, size - st["off"]))
        cut = data.rfind(b"\n") + 1  # a line still being written waits for the next run
        if not cut:
            break
        for line in data[:cut].split(b"\n"):
            if line:
                read_line(st, line)
        st["off"] += cut
    if st.get("saved") != st["off"]:
        st["saved"] = st["off"]
        st["ended"] = st["ended"][-300:]
        if len(st["uses"]) > 200:
            st["uses"] = dict(list(st["uses"].items())[-200:])
        tmp = f"{spot}.{os.getpid()}"
        with open(tmp, "w") as h:
            json.dump(st, h)
        os.replace(tmp, spot)
    return st


def claude_tasks(path, sid, since):
    st = background(path, sid)
    ended, deleted, now = set(st.get("ended", [])), set(st.get("deleted", [])), now_ms()
    out = []
    for tid, t in (st.get("tasks") or {}).items():
        kind = t["kind"]
        # A session's work dies with its process: what an earlier run of a resumed session started is gone.
        if tid in ended or (t["started"] < since - 5000 and not t.get("durable")):
            continue
        if kind == "monitor" and t.get("until") and t["until"] < now:
            continue
        if kind == "wakeup" and t.get("at", 0) < now:
            continue
        if kind == "cron" and (tid in deleted or not (t.get("recurring") and now - t["started"] < 7 * 86400000 or (t.get("next") or 0) > now - 120000)):
            continue
        out.append({"kind": kind, "id": tid, "title": t["title"], "started": t["started"], "status": "working" if kind in ("shell", "monitor") else "idle",
                    "at": t.get("at"), "schedule": t.get("schedule"), "file": t.get("file")})
    out += subagents(path, ended)
    return sorted(out, key=lambda t: t["started"])


def subagents(path, ended):
    out, now = [], time.time()
    for f in glob.glob(glob.escape(path[:-6]) + "/subagents/*.jsonl"):
        meta = read_json(f[:-6] + ".meta.json") or {}
        aid = os.path.basename(f)[6:-6] if os.path.basename(f).startswith("agent-") else os.path.basename(f)[:-6]
        try:
            st = os.stat(f)
        except OSError:
            continue
        if meta.get("finished") or aid in ended or now - st.st_mtime > STALE_SUBAGENT:
            continue
        born = getattr(st, "st_birthtime", st.st_ctime)
        out.append({"kind": "subagent", "id": aid, "title": one_line(meta.get("description") or meta.get("agentType") or "Subagent"),
                    "type": meta.get("agentType"), "started": int(born * 1000), "status": "working", "file": f})
    return out


def claude():
    sessions = []
    for f in glob.glob(f"{HOME}/.claude/sessions/*.json"):
        d = read_json(f)
        if isinstance(d, dict) and isinstance(d.get("pid"), int) and d.get("sessionId") and d.get("kind", "interactive") == "interactive" and alive(d["pid"]):
            sessions.append(d)
    sessions.sort(key=lambda d: d.get("startedAt") or 0)
    where = environments([d["pid"] for d in sessions])
    out = {}
    for d in sessions:
        terminal = where.get(d["pid"])
        if not terminal:
            continue
        try:
            out[terminal] = claude_info(d)
        except (OSError, ValueError) as e:  # this one's files changed under it: the others still show
            print(f"claude {d['sessionId']}: {e}", file=sys.stderr)
    return out


def claude_info(d):
    sid = d["sessionId"]
    snap = read_json(f"{APP}/data/agents-live/{sid}.json") or {}
    path = snap.get("transcript_path") or next(iter(glob.glob(f"{HOME}/.claude/projects/*/{glob.escape(sid)}.jsonl")), None)
    reply_at, mid, usage = last_reply(path) if path else (None, None, None)
    info = {"agent": "claude", "session": sid, "model": model_name(mid), "effort": None, "ctx": None, "tokens": None, "window": None,
            "replyAt": reply_at, "cacheUntil": None, "tasks": []}
    if usage:
        info["tokens"] = sum(int(usage.get(k) or 0) for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
        cc = usage.get("cache_creation") or {}
        ttl = 3600 if (cc.get("ephemeral_1h_input_tokens") or 0) > 0 else 300
        info["cacheUntil"] = reply_at + ttl * 1000 if reply_at else None
    if snap.get("session_id") == sid:
        model, cw = snap.get("model") or {}, snap.get("context_window") or {}
        info["model"] = model.get("display_name") or info["model"]
        info["effort"] = (snap.get("effort") or {}).get("level")
        info["window"] = cw.get("context_window_size")
        if cw.get("used_percentage") is not None and (snap.get("at", 0) * 1000 >= (reply_at or 0) - 5000):
            info["ctx"] = cw["used_percentage"]
        cache = snap.get("prompt_cache") or {}
        if cache.get("expires_at") and snap.get("at", 0) * 1000 >= (reply_at or 0) - 5000:
            info["cacheUntil"] = int(cache["expires_at"]) * 1000
    if info["ctx"] is None and info["tokens"]:
        window = info["window"] or next((v for k, v in WINDOWS.items() if k in (mid or "")), 200000)
        if info["tokens"] > window:
            window = 1000000
        info["window"] = window
        info["ctx"] = round(100 * info["tokens"] / window)
    if path:
        info["tasks"] = claude_tasks(path, sid, d.get("startedAt") or 0)
    info["pid"] = d["pid"]
    return info


# ---- Codex: the rollout file each codex process has open

def codex():
    table = subprocess.run(["ps", "-axo", "pid=,command="], capture_output=True, text=True, errors="replace").stdout
    pids = []
    for line in table.splitlines():
        pid, _, command = line.strip().partition(" ")
        words = command.split()
        first = next((i for i, w in enumerate(words[:2]) if os.path.basename(w) == "codex"), None)
        if first is not None and not (words[first + 1:first + 2] and words[first + 1] in ("app-server", "mcp-server", "exec", "e")) and pid.isdigit():
            pids.append(int(pid))
    where = environments(pids)
    out = {}
    for pid, terminal in where.items():
        opened = subprocess.run(["lsof", "-a", "-p", str(pid), "-Fn"], capture_output=True, text=True, errors="replace").stdout.splitlines()
        rollout = next((x[1:] for x in opened if x.startswith("n") and "/.codex/sessions/" in x and x.endswith(".jsonl")), None)
        if rollout:
            out[terminal] = codex_info(rollout)
    return out


def codex_info(path):
    info = {"agent": "codex", "session": os.path.basename(path)[:-6], "model": None, "effort": None, "ctx": None, "tokens": None, "window": None,
            "replyAt": None, "cacheUntil": None, "tasks": []}
    for line in reversed(tail_lines(path, 4 * 1024 * 1024)):
        if not info["model"] and b'"turn_context"' in line:
            try:
                p = json.loads(line).get("payload") or {}
            except ValueError:
                continue
            info["model"], info["effort"] = model_name(p.get("model")), p.get("effort") or p.get("reasoning_effort")
        elif info["tokens"] is None and b'"token_count"' in line:
            try:
                d = json.loads(line)
            except ValueError:
                continue
            i = (d.get("payload") or {}).get("info") or {}
            last, window = i.get("last_token_usage") or {}, i.get("model_context_window")
            if last.get("total_tokens"):
                info["tokens"], info["window"] = last["total_tokens"], window
                info["ctx"] = round(100 * last["total_tokens"] / window) if window else None
                info["replyAt"] = iso_ms(d.get("timestamp"))
        if info["model"] and info["tokens"] is not None:
            break
    return info


# ---- follow: a peek's view of a task

def follow(path):
    """A shell's output as it is; a subagent's transcript as its words and tool calls, as they come.
    Ends after half an hour without anything new, so a peek left open doesn't run on for ever."""
    readable = path.endswith(".jsonl")
    off, quiet, finished = 0, time.time(), False
    while time.time() - quiet < 1800:
        try:
            size = os.path.getsize(path)
        except OSError:
            print("This output is gone (the task ended, or its files were cleaned up).")
            sys.stdout.flush()
            time.sleep(30)
            return
        if size > off:
            quiet = time.time()
            with open(path, "rb") as h:
                h.seek(off)
                data = h.read(size - off)
            cut = data.rfind(b"\n") + 1 if readable else len(data)
            off += cut
            chunk = data[:cut]
            if not readable:
                sys.stdout.write(chunk.decode("utf-8", "replace"))
            else:
                for line in chunk.split(b"\n"):
                    show(line)
            sys.stdout.flush()
        if readable and not finished and (read_json(path[:-6] + ".meta.json") or {}).get("finished"):
            finished = True
            print("\033[2m— finished —\033[0m")
        time.sleep(0.5)


def show(line):
    try:
        d = json.loads(line)
    except ValueError:
        return
    if not isinstance(d, dict) or d.get("type") not in ("user", "assistant"):
        return
    content = (d.get("message") or {}).get("content")
    parts = [{"type": "text", "text": content}] if isinstance(content, str) else content or []
    for c in parts:
        if not isinstance(c, dict):
            continue
        if c.get("type") == "text" and c.get("text", "").strip():
            who = "\033[36m›\033[0m " if d["type"] == "user" else ""
            print(f"{who}{c['text'].strip()}\n")
        elif c.get("type") == "tool_use":
            i = c.get("input") or {}
            what = i.get("description") or i.get("command") or i.get("file_path") or i.get("pattern") or i.get("url") or ""
            print(f"\033[2m● {c.get('name')} {one_line(what, 160)}\033[0m")


def main(argv):
    if argv[:1] == ["reply"] and len(argv) == 2:
        sid = argv[1]
        if not re.fullmatch(r"[0-9A-Za-z-]{8,64}", sid):
            raise SystemExit("not a session id")
        path = next(iter(glob.glob(f"{HOME}/.claude/projects/*/{sid}.jsonl")), None)
        sys.stdout.write(reply_text(path) if path else "")
        return
    if argv[:1] == ["follow"] and len(argv) == 2:
        try:
            follow(argv[1])
        except KeyboardInterrupt:
            pass
        return
    found = {}
    for source in (claude, codex):
        try:
            for terminal, info in source().items():
                found.setdefault(terminal, info)  # the terminal's own agent first: a codex a Claude agent runs doesn't replace it
        except Exception as e:  # one agent's trouble leaves the others shown
            print(f"{source.__name__}: {e}", file=sys.stderr)
    json.dump({"terminals": found, "at": now_ms()}, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main(sys.argv[1:])
