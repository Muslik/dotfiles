#!/usr/bin/env python3
"""Past agent sessions of a repository, for "continue a session" in the review's Start panel.

sessions.py <worktree> [<other checkout> ...] prints a JSON list, those that last worked in <worktree>
first, then the newest: { agent, id, title, at (ms), here, live }. Reads Claude Code's transcripts
(~/.claude/projects, one folder per starting directory) and Codex's (~/.codex/sessions).
"""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib" / "py"))
import agents  # noqa: E402

LIMIT = 15


def newest(files, limit):
    timed = []
    for f in files:
        try:
            timed.append((os.path.getmtime(f), f))
        except OSError:
            pass
    return sorted(timed, reverse=True)[:limit]


def inside(path, root):
    return path == root or (path or "").startswith(root + "/")


def one_line(text):
    return " ".join((text or "").split())[:120]


def claude(roots):
    live = {d["sessionId"] for d in agents.claude_live_sessions()}
    for at, f in newest([x for r in roots for x in agents.claude_transcripts(r)], LIMIT * 2):
        with open(f, "rb") as h:
            data = h.read()
        title = agents.last_value(data, b"customTitle") or agents.last_value(data, b"aiTitle") or agents.last_value(data, b"lastPrompt")
        if not title or b'"type":"assistant"' not in data or b'"entrypoint":"sdk-cli"' in data[:20000]:
            continue
        sid = os.path.basename(f)[:-6]
        yield {"agent": "claude", "id": sid, "title": one_line(title), "at": int(at * 1000),
               "here": inside(agents.last_value(data, b"cwd"), roots[0]), "live": sid in live}


def codex(roots):
    names = agents.codex_thread_names()
    for at, f in newest(agents.codex_session_files(), 80):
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
