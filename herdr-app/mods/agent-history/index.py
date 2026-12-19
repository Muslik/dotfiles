#!/usr/bin/env python3
"""Sessions of Claude Code, Codex, OpenCode, Cursor, Pi, Gemini and Antigravity on this computer, for the Agents panel.

  list                         every session, newest first (a cache keeps what didn't change)
  detail <agent> <id>          first prompt, latest turns, subagents
  search <text>                sessions with the text anywhere in them, as agent:id
  handoff <agent> <id> <how>   a prompt for another agent: "summary" or "full"
  running <agent> <id>         why the session can't be changed now (a program may have it open), or null
  trash <agent> <id>           moves the files of a Claude, Pi or Gemini session to the Trash (Codex and OpenCode have their own delete)

Everything but trash only reads. Prints JSON. HOME can point elsewhere (tests).
"""
import glob
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time
from urllib.parse import unquote

HOME = os.path.expanduser("~")
CACHE = os.environ.get("AGENT_HISTORY_CACHE") or f"{HOME}/.config/herdr-app/data/agent-history.json"
VERSION = 3
CODEX, OPENCODE = f"{HOME}/.codex/state_5.sqlite", f"{HOME}/.local/share/opencode/opencode.db"


def one_line(text, limit=240):
    return " ".join((text or "").split())[:limit]


def database(path, query, args=(), extra=""):
    if not os.path.exists(path):
        return []
    # While its program opens or closes it, a database can refuse a reader: then it is read as the file is. A failure is
    # said, never taken for "no sessions".
    for how in ("mode=ro", "mode=ro&immutable=1"):
        try:
            db = sqlite3.connect(f"file:{path}?{how}{extra}", uri=True, timeout=3)
            db.row_factory = sqlite3.Row
            try:
                return [dict(r) for r in db.execute(query, args)]
            finally:
                db.close()
        except sqlite3.Error as e:
            failed = e
    raise RuntimeError(f"can't read {path}: {failed}")


# ---- Claude Code: ~/.claude/projects/<folder>/<id>.jsonl, subagents in <id>/subagents

def last_value(data, key):
    mark = b'"%s":"' % key
    at = data.rfind(mark)
    m = re.compile(rb'"((?:[^"\\]|\\.)*)"').match(data, at + len(mark) - 1) if at >= 0 else None
    try:
        return json.loads(m.group(0)) if m else None
    except ValueError:
        return None


def first_value(data, key):
    m = re.search(rb'"%s":("(?:[^"\\]|\\.)*")' % key, data)
    return json.loads(m.group(1)) if m else None


def claude_turn(line):
    """(who, text) of a transcript line a person would call a message."""
    if b'"type":"user"' not in line and b'"type":"assistant"' not in line:
        return None
    try:
        d = json.loads(line)
    except ValueError:
        return None
    if d.get("type") not in ("user", "assistant") or d.get("isMeta") or d.get("isSidechain"):
        return None
    content = (d.get("message") or {}).get("content")
    parts = [content] if isinstance(content, str) else [c.get("text", "") for c in content or [] if isinstance(c, dict) and c.get("type") == "text"]
    text = "\n".join(p for p in parts if p.strip()).strip()
    if d["type"] == "user":
        text = re.sub(r"<system-reminder>.*?</system-reminder>", "", text, flags=re.S).strip()
        if re.match(r"<(command-|local-command|task-notification|bash-)", text):
            return None
    return ("you" if d["type"] == "user" else "agent", text) if text else None


def turns_from_end(lines, limit):
    out = []
    for line in reversed(lines):
        turn = claude_turn(line)
        if turn:
            out.append(turn)
            if len(out) == limit:
                break
    return out[::-1]


def claude_files():
    return glob.glob(f"{HOME}/.claude/projects/*/*.jsonl")


def message_count(data):
    """What a person would call messages: not the tools' results, not the agent's steps without a word."""
    n = 0
    for line in data.split(b"\n"):
        if b'"type":"user"' in line:
            n += b'"type":"tool_result"' not in line
        elif b'"type":"assistant"' in line:
            n += b'"type":"text"' in line
    return n


def claude_session(path):
    with open(path, "rb") as h:
        data = h.read()
    if b'"type":"assistant"' not in data or b'"entrypoint":"sdk-cli"' in data[:20000]:
        return None
    last = turns_from_end(data[-600000:].split(b"\n"), 1)
    title = last_value(data, b"customTitle") or last_value(data, b"aiTitle") or last_value(data, b"lastPrompt")
    if not title:
        title = next((t[1] for t in map(claude_turn, data[:400000].split(b"\n")) if t and t[0] == "you"), "")
    return {"title": one_line(title, 120), "who": last[0][0] if last else "", "text": one_line(last[0][1]) if last else "",
            "msgs": message_count(data), "subagents": len(glob.glob(glob.escape(path[:-6]) + "/subagents/*.jsonl")),
            "model": last_value(data, b"model"), "branch": last_value(data, b"gitBranch"), "cwd": last_value(data, b"cwd") or "", "start": first_value(data, b"cwd") or ""}


def terminal_of(pid):
    """The address of this Herdr's terminal a process runs in, or None."""
    env = subprocess.run(["ps", "eww", "-o", "command=", "-p", str(pid)], capture_output=True, text=True, errors="replace").stdout
    m = re.search(r"\bHC_TERMINAL_ID=(\S+)", env)
    return m.group(1) if m else None


PROGRAMS = {"cursor": "cursor-agent", "antigravity": "agy"}
SERVERS = {"codex": {"app-server", "mcp-server"}, "opencode": {"serve", "acp"}}


def is_program(agent, words):
    """The program itself or an interpreter running it; not its background servers. Cursor's is node in a folder of its own."""
    for i, w in enumerate(words[:2]):
        if os.path.basename(w) == PROGRAMS.get(agent, agent) or (agent == "cursor" and "/cursor-agent/" in w):
            return not (words[i + 1:i + 2] and words[i + 1] in SERVERS.get(agent, ()))
    return False


def processes(agent):
    """Running programs of an agent that keeps no list of its own: [{ pid, parent, command, cwd, files, started }]."""
    out = []
    table = subprocess.run(["ps", "-axo", "pid=,ppid=,etime=,command="], capture_output=True, text=True, errors="replace").stdout
    for line in table.splitlines():
        pid, parent, age, command = (line.split(None, 3) + ["", "", "", ""])[:4]
        if not is_program(agent, command.split()):
            continue
        try:
            opened = subprocess.run(["lsof", "-a", "-p", pid, "-F", "fn"], capture_output=True, text=True, errors="replace").stdout.splitlines()
        except OSError:
            opened = []  # its folder stays unknown, so nothing is called closed
        cwd = next((opened[i + 1][1:] for i, x in enumerate(opened[:-1]) if x == "fcwd"), None)
        days, clock = age.split("-") if "-" in age else ("0", age)
        seconds = sum(int(x) * 60 ** i for i, x in enumerate(reversed(clock.split(":")))) + int(days) * 86400
        out.append({"pid": pid, "parent": parent, "command": command, "cwd": cwd, "files": {x[1:] for x in opened if x.startswith("n/")}, "started": (time.time() - seconds) * 1000})
    parents = {p["parent"] for p in out}
    return [p for p in out if p["pid"] not in parents]  # a launcher only waits for the program it started


def has_open(p, sid):
    """A chat kept in a folder or a database named after it."""
    return any(f"/{sid}/" in f or f"/{sid}.db" in f for f in p["files"])


def holds(p, s):
    """This program has this session open for certain: its log or its chat's folder, or it was started to go on with it.
    An id elsewhere is no sign: a copy (fork) names the original, and so does a prompt."""
    sid, command = re.escape(s["id"]), p["command"]
    named = re.search(rf"\s(?:--resume|-r|--session|-s|--conversation)[ =](?:\S*[/_])?{sid}(?:\.jsonl)?(?:\s|$)|\sresume\s(?:.*\s)?{sid}(?:\s|$)", command)
    return bool(named and not re.search(r"\s--fork(\s|$)", command)) or bool(s["log"]) and s["log"] in p["files"] or has_open(p, s["id"])


def mark_running(agent, found):
    """Codex, OpenCode and Cursor don't say which session a program has open: the one it holds, else the newest one of
    its folder that was written to since it started."""
    for p in processes(agent):
        s = next((s for s in found if holds(p, s)), None)
        s = s or next((s for s in sorted(found, key=lambda s: -s["at"]) if s["cwd"] and s["cwd"] == p["cwd"] and s["at"] >= p["started"] - 5000), None)
        if s:
            s["live"] = {"status": None, "terminal": terminal_of(p["pid"])}
    return found


def running(agent, sid):
    if agent == "claude":
        return "This session is running" if sid in live_claude() else None
    found = list(SOURCES[agent]())
    s = next((s for s in found if s["id"] == sid), None)
    for p in processes(agent):
        if not s or holds(p, s):
            return f"{agent} has this session open: close it first"
        if any(x["log"] and x["log"] in p["files"] or has_open(p, x["id"]) for x in found):
            continue  # it has another one open
        if not s["cwd"] or not p["cwd"] or s["cwd"] == p["cwd"]:
            return f"{agent} is running in this session's folder and may have it open: close it first"
    return None


def live_claude():
    """Session id -> { status, terminal } of the Claude processes that run now; terminal: its address when it is in this Herdr."""
    out = {}
    for f in glob.glob(f"{HOME}/.claude/sessions/*.json"):
        try:
            with open(f) as h:
                d = json.load(h)
            os.kill(d["pid"], 0)
            out[d["sessionId"]] = {"status": d.get("status"), "terminal": terminal_of(d["pid"])}
        except (OSError, ValueError, KeyError, TypeError):
            pass
    return out


def claude():
    old = {}
    try:
        with open(CACHE) as h:
            saved = json.load(h)
        old = saved["claude"] if saved.get("version") == VERSION else {}
    except (OSError, ValueError, KeyError):
        pass
    now, live = {}, live_claude()
    for path in claude_files():
        try:
            st = os.stat(path)
            stamp = [st.st_mtime, st.st_size]
            known = old.get(path)
            if not known or known["stamp"] != stamp:
                known = {"stamp": stamp, "session": claude_session(path)}
        except OSError:
            continue
        now[path] = known
        if known["session"]:
            sid = os.path.basename(path)[:-6]
            yield {"agent": "claude", "id": sid, "at": int(st.st_mtime * 1000), "log": path, "live": live.get(sid), "archived": False, **known["session"]}
    if now != old:
        os.makedirs(os.path.dirname(CACHE), exist_ok=True)
        tmp = f"{CACHE}.{os.getpid()}"
        with open(tmp, "w") as h:
            json.dump({"version": VERSION, "claude": now}, h, ensure_ascii=False)
        os.replace(tmp, CACHE)


def claude_path(sid):
    if not re.fullmatch(r"[0-9a-fA-F-]{8,64}", sid):
        raise SystemExit("not a session id")
    found = glob.glob(f"{HOME}/.claude/projects/*/{sid}.jsonl")
    if not found:
        raise SystemExit("this session's log is gone")
    return found[0]


def claude_detail(sid):
    path = claude_path(sid)
    with open(path, "rb") as h:
        lines = h.read().split(b"\n")
    first = next((t[1] for t in map(claude_turn, lines) if t and t[0] == "you"), "")
    subs = []
    for f in sorted(glob.glob(glob.escape(path[:-6]) + "/subagents/*.jsonl"), key=os.path.getmtime, reverse=True):
        meta = {}
        try:
            with open(f[:-6] + ".meta.json") as h:
                meta = json.load(h)
        except (OSError, ValueError):
            pass
        with open(f, "rb") as h:
            data = h.read()
        subs.append({"title": meta.get("description") or os.path.basename(f)[:-6], "kind": meta.get("agentType") or "agent",
                     "done": meta.get("finished") is not False, "msgs": message_count(data), "log": f})
    return {"first": first, "turns": turns_from_end(lines, 6), "subagents": subs, "log": path}


# ---- Codex: its thread table, transcripts in rollout_path (packed as .zst after a while)

CODEX_ROWS = """select id, rollout_path, coalesce(nullif(name, ''), nullif(title, ''), first_user_message) as title, cwd, git_branch, model, archived, preview,
  coalesce(updated_at_ms, updated_at * 1000) as at from threads where source in ('cli', 'vscode') and coalesce(thread_source, 'user') = 'user'
  and coalesce(first_user_message, '') <> ''"""


def codex():
    try:
        children = {r["p"]: r["n"] for r in database(CODEX, "select parent_thread_id as p, count(*) as n from thread_spawn_edges group by 1")}
    except RuntimeError:
        children = {}  # only a count; the sessions themselves say it if they can't be read
    for r in database(CODEX, CODEX_ROWS):
        yield {"agent": "codex", "id": r["id"], "at": r["at"], "log": codex_log(r["rollout_path"]), "live": None, "archived": bool(r["archived"]),
               "title": one_line(r["title"], 120), "who": "you", "text": one_line(r["preview"]), "msgs": None, "subagents": children.get(r["id"], 0),
               "model": r["model"], "branch": r["git_branch"], "cwd": r["cwd"] or ""}


def codex_log(path):
    if not path:
        return None
    moved = path.replace("/sessions/", "/archived_sessions/")
    flat = f"{HOME}/.codex/archived_sessions/{os.path.basename(path)}"
    return next((p for p in (path, f"{path}.zst", moved, f"{moved}.zst", flat, f"{flat}.zst") if os.path.exists(p)), None)


def codex_lines(path):
    if not path:
        return []
    if path.endswith(".zst"):
        zstd = shutil.which("zstd") or "/opt/homebrew/bin/zstd"
        try:
            return subprocess.run([zstd, "-dc", path], capture_output=True).stdout.split(b"\n")
        except OSError:
            return []
    with open(path, "rb") as h:
        return h.read().split(b"\n")


def codex_turns(lines):
    for line in lines:
        if b'"message"' not in line or b'"role"' not in line:
            continue
        try:
            p = json.loads(line).get("payload") or {}
        except (ValueError, AttributeError):
            continue
        if p.get("type") != "message" or p.get("role") not in ("user", "assistant"):
            continue
        text = "\n".join(c.get("text", "") for c in p.get("content") or [] if c.get("type") in ("input_text", "output_text", "text")).strip()
        if text and not (p["role"] == "user" and re.match(r"<\w+|# AGENTS\.md", text)):
            yield ("you" if p["role"] == "user" else "agent", text)


def codex_detail(sid):
    rows = database(CODEX, "select rollout_path, first_user_message from threads where id = ?", (sid,))
    if not rows:
        raise SystemExit("Codex doesn't know this session")
    log = codex_log(rows[0]["rollout_path"])
    turns = list(codex_turns(codex_lines(log)))
    children = database(CODEX, """select t.id, t.title, t.agent_role, t.agent_nickname, t.rollout_path from thread_spawn_edges e
      join threads t on t.id = e.child_thread_id where e.parent_thread_id = ?""", (sid,))
    subs = [{"title": one_line(r["title"], 120) or r["id"][:8], "kind": r["agent_role"] or r["agent_nickname"] or "subagent", "done": True,
             "msgs": None, "log": codex_log(r["rollout_path"])} for r in children]
    return {"first": rows[0]["first_user_message"] or "", "turns": turns[-6:], "subagents": subs, "log": log, "msgs": len(turns)}


# ---- OpenCode: one database

OPENCODE_TEXT = """select json_extract(m.data, '$.role') as role, json_extract(p.data, '$.text') as text from part p join message m on m.id = p.message_id
  where p.session_id = ? and json_extract(p.data, '$.type') = 'text' and coalesce(json_extract(p.data, '$.synthetic'), 0) = 0 order by p.time_created"""


def opencode():
    counts = {r["s"]: r["n"] for r in database(OPENCODE, "select session_id as s, count(*) as n from message group by 1")}
    children = {r["p"]: r["n"] for r in database(OPENCODE, "select parent_id as p, count(*) as n from session where parent_id is not null group by 1")}
    for r in database(OPENCODE, "select id, title, directory, model, time_updated, time_archived from session where parent_id is null"):
        last = [x for x in database(OPENCODE, OPENCODE_TEXT + " desc limit 1", (r["id"],)) if x["text"]]
        model = r["model"]
        try:
            model = json.loads(model).get("id") or model
        except (TypeError, ValueError, AttributeError):
            pass
        yield {"agent": "opencode", "id": r["id"], "at": r["time_updated"], "log": None, "live": None, "archived": bool(r["time_archived"]),
               "title": one_line(r["title"], 120), "who": "you" if last and last[0]["role"] == "user" else "agent", "text": one_line(last[0]["text"]) if last else "",
               "msgs": counts.get(r["id"], 0), "subagents": children.get(r["id"], 0), "model": model, "branch": None, "cwd": r["directory"] or ""}


def opencode_detail(sid):
    rows = database(OPENCODE, OPENCODE_TEXT, (sid,))
    turns = [("you" if r["role"] == "user" else "agent", r["text"].strip()) for r in rows if (r["text"] or "").strip()]
    subs = [{"title": r["title"], "kind": r["agent"] or "subagent", "done": True, "msgs": None, "log": None}
            for r in database(OPENCODE, "select title, agent from session where parent_id = ?", (sid,))]
    return {"first": next((x for who, x in turns if who == "you"), ""), "turns": turns[-6:], "subagents": subs, "log": None}


# ---- Cursor: a name and a date; its messages are in a format of its own

def cursor():
    for f in glob.glob(f"{HOME}/.cursor/chats/*/*/store.db"):
        try:
            rows = database(f, "select value from meta limit 1", extra="&immutable=1")
        except RuntimeError:
            continue  # one chat being written, not all of them
        for r in rows:
            try:
                d = json.loads(bytes.fromhex(r["value"]))
            except (ValueError, TypeError):
                continue
            yield {"agent": "cursor", "id": os.path.basename(os.path.dirname(f)), "at": int(os.path.getmtime(f) * 1000), "log": None, "live": None,
                   "archived": False, "title": one_line(d.get("name"), 120) or "Cursor chat", "who": "", "text": "", "msgs": None, "subagents": 0,
                   "model": d.get("lastUsedModel"), "branch": None, "cwd": ""}


# ---- Pi: ~/.pi/agent/sessions/<folder>/<time>_<id>.jsonl

def words(content):
    """The text of a message, without its tools and thoughts."""
    if isinstance(content, str):
        return content.strip()
    return "\n".join(b["text"] for b in content or [] if isinstance(b, dict) and b.get("text") and b.get("type", "text") == "text").strip()


def pi_files():
    return glob.glob(f"{HOME}/.pi/agent/sessions/*/*.jsonl")


def pi_read(path):
    d = {"id": os.path.basename(path)[:-6].split("_")[-1], "log": path, "turns": [], "model": None, "cwd": "", "name": ""}
    with open(path, encoding="utf-8", errors="replace") as h:
        for line in h:
            try:
                e = json.loads(line)
            except ValueError:
                continue  # its last line may be half written
            if not isinstance(e, dict):
                continue
            m = e.get("message") or {}
            if e.get("type") == "session":
                d["id"], d["cwd"] = e.get("id") or d["id"], e.get("cwd") or ""
            elif e.get("type") == "model_change":
                d["model"] = e.get("modelId")
            elif e.get("type") == "session_info":
                d["name"] = e.get("name") or ""
            elif m.get("role") in ("user", "assistant") and (text := words(m.get("content"))):
                d["turns"].append(("you" if m["role"] == "user" else "agent", text))
    return d


def pi():
    return (as_session("pi", d) for d in map(pi_read, pi_files()) if d["turns"])


# ---- Gemini: ~/.gemini/tmp/<project>/chats/session-*.json, newer ones .jsonl: a first line, then changes to it

def gemini_files():
    return glob.glob(f"{HOME}/.gemini/tmp/*/chats/session-*.json*")


def gemini_read(path):
    with open(path, encoding="utf-8", errors="replace") as h:
        text = h.read()
    chat, messages = {}, {}
    for part in [text] if path.endswith(".json") else text.splitlines():
        try:
            e = json.loads(part)
        except ValueError:
            continue  # being written
        if not isinstance(e, dict):
            continue
        if back := e.get("$rewindTo"):  # the person went back: that message and what followed are gone
            ids = list(messages)
            for i in ids[ids.index(back):] if back in ids else ids:
                del messages[i]
            continue
        e = e.get("$set", e)
        for m in e.get("messages") or ([e] if e.get("type") else []):
            messages[m.get("id")] = m
        chat.update({k: v for k, v in e.items() if k in ("sessionId", "kind")})
    turns = [("you" if m["type"] == "user" else "agent", t) for m in messages.values() if m.get("type") in ("user", "gemini") and (t := words(m.get("content"))) and not t.startswith("<session_context>")]
    return {"id": chat.get("sessionId") or "", "log": path, "turns": turns, "kind": chat.get("kind"), "cwd": "", "name": "",
            "model": next((m["model"] for m in reversed(list(messages.values())) if m.get("model")), None)}


def gemini_folders():
    """Its folders are named after a project's path: its hash, or a short name with the path in a file."""
    try:
        with open(f"{HOME}/.gemini/projects.json") as h:
            known = set(json.load(h)["projects"])
    except (OSError, ValueError, KeyError):
        known = set()
    try:
        known |= {r["cwd"] for r in database(CODEX, "select distinct cwd from threads")}
    except RuntimeError:
        pass  # only a hint
    known |= {s["cwd"] for s in claude()}
    return {hashlib.sha256(p.encode()).hexdigest(): p for p in known if p}


def gemini():
    folders, best = None, {}
    for f in gemini_files():
        d = gemini_read(f)
        # One session can be in several files; without an answer there is nothing to go on from.
        if d["id"] and d["kind"] != "subagent" and any(w == "agent" for w, _ in d["turns"]) and len(d["turns"]) > len(best.get(d["id"], {"turns": []})["turns"]):
            best[d["id"]] = d
    for d in best.values():
        folder = os.path.dirname(os.path.dirname(d["log"]))
        try:
            with open(f"{folder}/.project_root") as h:
                d["cwd"] = h.read().strip()
        except OSError:
            folders = folders or gemini_folders()
            d["cwd"] = folders.get(os.path.basename(folder), "")
        yield as_session("gemini", d)


def as_session(agent, d):
    who, text = d["turns"][-1]
    first = next((t for w, t in d["turns"] if w == "you"), text)
    return {"agent": agent, "id": d["id"], "at": int(os.path.getmtime(d["log"]) * 1000), "log": d["log"], "live": None, "archived": False,
            "title": one_line(d["name"] or first, 120), "who": who, "text": one_line(text), "msgs": len(d["turns"]), "subagents": 0, "model": d["model"], "branch": None, "cwd": d["cwd"]}


def file_detail(files, read):
    def detail(sid):
        found = sorted((d for d in map(read, files()) if d["id"] == sid), key=lambda d: len(d["turns"]))
        if not found:
            raise SystemExit("This session is gone")
        d = found[-1]
        return {"first": next((t for w, t in d["turns"] if w == "you"), ""), "turns": d["turns"][-6:], "subagents": [], "log": d["log"], "msgs": len(d["turns"])}
    return detail


# ---- Antigravity's CLI: its messages are in a format of its own, so only names, folders and dates

def antigravity():
    root = f"{HOME}/.gemini/antigravity-cli"
    known = {r["id"]: r for r in database(f"{root}/conversation_summaries.db", """select conversation_id as id, coalesce(nullif(title, ''), preview) as title, step_count as n,
      workspace_uris as folders, parent_conversation_id as parent from conversation_summaries""")}
    asked = {}
    try:
        with open(f"{root}/history.jsonl", encoding="utf-8", errors="replace") as h:
            for line in h:
                e = json.loads(line)
                asked.setdefault(e.get("conversationId"), e)
    except (OSError, ValueError):
        pass
    for f in glob.glob(f"{root}/conversations/*.db"):
        sid = os.path.basename(f)[:-3]
        r, e = known.get(sid, {}), asked.get(sid, {})
        if r.get("parent"):
            continue
        folder = re.search(r'"file://([^"]+)"', r.get("folders") or "")
        yield {"agent": "antigravity", "id": sid, "at": int(os.path.getmtime(f) * 1000), "log": None, "live": None, "archived": False, "title": one_line(r.get("title") or e.get("display"), 120) or "Antigravity chat",
               "who": "", "text": "", "msgs": None, "subagents": 0, "model": None, "branch": None, "cwd": unquote(folder.group(1)) if folder else e.get("workspace") or ""}


SOURCES = {"claude": claude, "codex": codex, "opencode": opencode, "cursor": cursor, "pi": pi, "gemini": gemini, "antigravity": antigravity}
DETAIL = {"claude": claude_detail, "codex": codex_detail, "opencode": opencode_detail, "pi": file_detail(pi_files, pi_read), "gemini": file_detail(gemini_files, gemini_read)}


# ---- projects

def repository(cwd):
    """The main checkout of the repository a folder is in, or None (it has none, or is gone)."""
    path = cwd
    while path not in ("/", HOME, ""):
        git = f"{path}/.git"
        if os.path.isdir(git):
            return path
        if os.path.isfile(git):
            with open(git, errors="replace") as h:
                m = re.match(r"gitdir: (.+?)/\.git/worktrees/", h.read())
            return m.group(1) if m else path
        path = os.path.dirname(path)
    return None


def add_projects(found):
    """project: what a session is grouped under (a path), projectName. A removed worktree still says whose it was."""
    for s in found:  # a folder reached through a link (~/.config/x -> ~/dotfiles/x) is one place
        if s["cwd"] and os.path.isdir(s["cwd"]):
            s["cwd"] = os.path.realpath(s["cwd"])
    roots = {cwd: repository(cwd) for cwd in {s["cwd"] for s in found} if cwd and os.path.isdir(cwd)}
    by_name = {os.path.basename(r): r for r in sorted(filter(None, roots.values()))}
    for s in found:
        cwd = s["cwd"]
        root = roots.get(cwd)
        if s["branch"] == "HEAD" or not root and os.path.isdir(cwd):
            s["branch"] = None  # no branch: a detached checkout, or no repository
        if not root and (m := re.match(r"(.+)/\.claude/worktrees/", cwd)):
            root = m.group(1)
        if not root and (m := re.search(r"/\.worktrees/(?:repos/)?(.+?)(?:-\d{6,})?/", cwd + "/") or re.search(r"/([^/]+)-worktrees/", cwd)):
            root = by_name.get(m.group(1), m.group(1))
        if not root and not cwd.startswith(HOME) and re.match(r"(/private)?/(tmp|var/folders)(/|$)", cwd):
            s["project"], s["projectName"] = "/tmp", "Temporary folders"
            continue
        if "/Claude/scratch-workspaces/" in cwd:
            s["project"], s["projectName"] = "/claude-app", "Claude app"
            continue
        # Where it is now, not where it began: a session can move to another project. Only a step into a subfolder is none.
        start = s.get("start")
        s["project"] = root or (start if start and start != HOME and cwd.startswith(start + "/") else cwd)
        s["projectName"] = "Home folder" if s["project"] == HOME else os.path.basename(s["project"]) or "No folder"
    return found


def sessions():
    """Every agent's, newest first; failed: { agent: why } for those that couldn't be read."""
    out, failed = [], {}
    for name, source in SOURCES.items():
        try:
            out += list(source()) if name == "claude" else mark_running(name, list(source()))
        except Exception as e:  # one agent's odd file must not hide the others
            failed[name] = str(e) or type(e).__name__
    return {"sessions": sorted(add_projects(out), key=lambda s: -(s["at"] or 0)), "failed": failed}


def search(text):
    """Sessions with the text in a message (not in the tools' output or the agent's own instructions, as far as the logs tell them apart)."""
    # As the text is in the logs: quotes and newlines escaped, other letters as they are.
    needle = re.sub(r"([!-/:-@\[-`{-~])", r"\\\1", json.dumps(text, ensure_ascii=False)[1:-1])
    logs = {f: f"claude:{os.path.basename(f)[:-6]}" for f in claude_files()}
    logs.update({log: f"codex:{r['id']}" for r in database(CODEX, CODEX_ROWS) if (log := codex_log(r["rollout_path"]))})
    rg = shutil.which("rg") or "/opt/homebrew/bin/rg"
    if not os.path.exists(rg):
        raise SystemExit("Searching whole sessions needs ripgrep (brew install ripgrep)")
    # -z reads the packed ones too.
    r = subprocess.run([rg, "-z", "-i", "-l", "--no-messages", "--no-config", "-e", f'"role":"(user|assistant)".*{needle}', "--", *logs], capture_output=True, text=True) if logs else None
    if r and r.returncode not in (0, 1) and not r.stdout:
        raise SystemExit(r.stderr.strip()[:300] or "ripgrep failed")
    found = [logs[f] for f in (r.stdout.splitlines() if r else []) if f in logs]
    like = "%" + re.sub(r"([%_\\])", r"\\\1", text) + "%"
    rows = database(OPENCODE, "select distinct session_id as s from part where json_extract(data, '$.text') like ? escape '\\'", (like,))
    for agent, files, read in (("pi", pi_files, pi_read), ("gemini", gemini_files, gemini_read)):
        found += sorted({f"{agent}:{d['id']}" for d in map(read, files()) if any(text.lower() in t.lower() for _, t in d["turns"])})
    return found + [f"opencode:{r['s']}" for r in rows]


def handoff(agent, sid, how):
    d = DETAIL[agent](sid)
    log = d["log"]
    if how == "full" and log:
        packed = f" It is packed: read it with zstd -dc {log}" if log.endswith(".zst") else ""
        return f"Continue the work of an earlier {agent} session. Read its complete log first: {log}{packed}\nThen say in a few lines where it stopped, and go on from there."
    who = {"you": "Person", "agent": "Agent"}
    turns = "\n\n".join(f"{who[w]}: {x[:2500]}" for w, x in d["turns"])
    parts = [f"Continue the work of an earlier {agent} session. Check the state of the files yourself before changing anything.",
             f"## First request\n\n{d['first'][:4000]}", f"## Where it stopped\n\n{turns}"]
    cwd = next((s["cwd"] for s in SOURCES[agent]() if s["id"] == sid), "")
    if cwd and os.path.isdir(cwd):
        status = subprocess.run(["git", "--no-optional-locks", "status", "--short", "--branch"], cwd=cwd, capture_output=True, text=True).stdout.strip()
        if status:
            parts.append(f"## Files changed now\n\n{status[:3000]}")
    if log:
        parts.append(f"The complete log, if something is missing: {log}")
    return "\n\n".join(parts)


def trash(agent, sid):
    if agent not in ("claude", "pi", "gemini"):
        raise SystemExit(f"{agent} sessions are not files of their own")
    if running(agent, sid):
        raise SystemExit("this session is running")
    if agent == "pi" and processes("pi"):
        raise SystemExit("Pi doesn't show which session it has open: close it first")
    if agent == "claude":
        path = claude_path(sid)
        paths = [path, path[:-6]]
    else:
        files, read = {"pi": (pi_files, pi_read), "gemini": (gemini_files, gemini_read)}[agent]
        paths = [f for f in files() if read(f)["id"] == sid]
    for p in paths:
        if os.path.exists(p):
            target = f"{HOME}/.Trash/{os.path.basename(p)}"
            shutil.move(p, f"{target}.{int(time.time())}" if os.path.exists(target) else target)


def main(argv):
    command, args = argv[0] if argv else "list", argv[1:]
    if command == "list":
        return sessions()
    if command == "detail":
        return DETAIL[args[0]](args[1]) if args[0] in DETAIL else {"first": "", "turns": [], "subagents": [], "log": None}
    if command == "search":
        return search(args[0])
    if command == "handoff":
        return {"prompt": handoff(*args)}
    if command == "running":
        return running(*args)
    if command == "trash":
        return trash(*args)
    raise SystemExit(__doc__)


if __name__ == "__main__":
    print(json.dumps(main(sys.argv[1:]), ensure_ascii=False))
