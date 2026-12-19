#!/usr/bin/env python3
"""Past agent sessions of a repository, for "continue a session" in the review's Start panel.

sessions.py <worktree> [<other checkout> ...] prints a JSON list, those that last worked in <worktree>
first, then the newest: { agent, id, title, at (ms), here, live }. Reads Claude Code's transcripts
(~/.claude/projects, one folder per starting directory) and Codex's (~/.codex/sessions).
"""
import glob
import json
import os
import re
import sys

HOME = os.path.expanduser("~")
LIMIT = 15


def newest(files, limit):
    timed = []
    for f in files:
        try:
            timed.append((os.path.getmtime(f), f))
        except OSError:
            pass
    return sorted(timed, reverse=True)[:limit]


def last_value(data, key):
    """The value of the last `"key":"…"` in a transcript's bytes."""
    mark = b'"%s":"' % key
    at = data.rfind(mark)
    if at < 0:
        return None
    m = re.compile(rb'"((?:[^"\\]|\\.)*)"').match(data, at + len(mark) - 1)
    try:
        return json.loads(m.group(0)) if m else None
    except ValueError:
        return None


def inside(path, root):
    return path == root or (path or "").startswith(root + "/")


def one_line(text):
    return " ".join((text or "").split())[:120]


def live_claude():
    ids = set()
    for f in glob.glob(f"{HOME}/.claude/sessions/*.json"):
        try:
            d = json.load(open(f))
            os.kill(d["pid"], 0)
            ids.add(d["sessionId"])
        except (OSError, ValueError, KeyError, TypeError):
            pass
    return ids


def claude(roots):
    live = live_claude()
    folders = [f"{HOME}/.claude/projects/" + re.sub(r"[^A-Za-z0-9]", "-", r) for r in roots]
    for at, f in newest([x for d in folders for x in glob.glob(glob.escape(d) + "/*.jsonl")], LIMIT * 2):
        with open(f, "rb") as h:
            data = h.read()
        title = last_value(data, b"customTitle") or last_value(data, b"aiTitle") or last_value(data, b"lastPrompt")
        if not title or b'"type":"assistant"' not in data or b'"entrypoint":"sdk-cli"' in data[:20000]:
            continue
        sid = os.path.basename(f)[:-6]
        yield {"agent": "claude", "id": sid, "title": one_line(title), "at": int(at * 1000),
               "here": inside(last_value(data, b"cwd"), roots[0]), "live": sid in live}


def codex(roots):
    names = {}
    try:
        for line in open(f"{HOME}/.codex/session_index.jsonl"):
            d = json.loads(line)
            names[d["id"]] = d.get("thread_name")
    except (OSError, ValueError, KeyError):
        pass
    for at, f in newest(glob.glob(f"{HOME}/.codex/sessions/**/*.jsonl", recursive=True), 80):
        try:
            with open(f) as h:
                meta = json.loads(h.readline())["payload"]
        except (OSError, ValueError, KeyError):
            continue
        cwd = meta.get("cwd") or ""
        if names.get(meta.get("id")) and any(inside(cwd, r) for r in roots):
            yield {"agent": "codex", "id": meta["id"], "title": one_line(names[meta["id"]]), "at": int(at * 1000),
                   "here": inside(cwd, roots[0]), "live": False}


roots = [os.path.realpath(r) if os.path.exists(r) else r for r in sys.argv[1:]]
found = [*claude(roots), *codex(roots)]
found.sort(key=lambda s: (not s["here"], -s["at"]))
kept = []
for s in found:
    if sum(k["agent"] == s["agent"] for k in kept) < LIMIT:
        kept.append(s)
print(json.dumps(kept, ensure_ascii=False))
