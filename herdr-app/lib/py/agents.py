"""What the agent readers share: where Claude Code and Codex keep their sessions and how to read them.

Used by mods/agent-history/index.py, mods/workbench/agent-live.py, mods/workbench/usage.py and mods/wt-review/sessions.py.
Nothing is kept at import time: HOME and HERDR_APP_HOME are read on every call, so tests can point them elsewhere.
"""
from __future__ import annotations

import glob
import json
import os
import re
import shutil
import sqlite3
import subprocess
from typing import Any, Iterable


def home() -> str:
    """The user's home folder."""
    return os.path.expanduser("~")


def app_home() -> str:
    """Herdr's config folder: HERDR_APP_HOME, else ~/.config/herdr-app."""
    return os.path.expanduser(os.environ.get("HERDR_APP_HOME") or "~/.config/herdr-app")


# ---- Claude Code

def alive(pid: Any) -> bool:
    """Whether a process with this pid runs now."""
    try:
        os.kill(pid, 0)
        return True
    except (OSError, TypeError):
        return False


def read_json(path: str) -> Any:
    """The JSON in a file, or None when it is missing or not JSON."""
    try:
        with open(path) as h:
            return json.load(h)
    except (OSError, ValueError):
        return None


def claude_live_sessions(interactive_only: bool = False) -> list[dict]:
    """The records of ~/.claude/sessions/<pid>.json whose process still runs: { pid, sessionId, status, kind, startedAt, ... }.
    interactive_only drops background and SDK sessions."""
    found = []
    for f in glob.glob(f"{home()}/.claude/sessions/*.json"):
        d = read_json(f)
        if not (isinstance(d, dict) and isinstance(d.get("pid"), int) and d.get("sessionId") and alive(d["pid"])):
            continue
        if interactive_only and d.get("kind", "interactive") != "interactive":
            continue
        found.append(d)
    return found


def claude_project_folder(cwd: str) -> str:
    """The folder of ~/.claude/projects where Claude Code keeps the sessions started in cwd: every character but letters and digits becomes -."""
    return f"{home()}/.claude/projects/" + re.sub(r"[^A-Za-z0-9]", "-", cwd)


def claude_transcripts(cwd: str | None = None) -> list[str]:
    """Every session transcript (.jsonl) of Claude Code, or those of the sessions started in cwd."""
    folder = glob.escape(claude_project_folder(cwd)) if cwd is not None else f"{home()}/.claude/projects/*"
    return glob.glob(folder + "/*.jsonl")


def claude_transcript(sid: str) -> str | None:
    """The transcript of the session with this id, or None."""
    return next(iter(glob.glob(f"{home()}/.claude/projects/*/{glob.escape(sid)}.jsonl")), None)


def claude_subagent_logs(transcript: str) -> list[str]:
    """The transcripts of the subagents a session started."""
    return glob.glob(glob.escape(transcript[:-6]) + "/subagents/*.jsonl")


# ---- transcripts: JSON lines

def last_value(data: bytes, key: bytes) -> Any:
    """The value of the last `"key":"…"` in a transcript's bytes, or None."""
    mark = b'"%s":"' % key
    at = data.rfind(mark)
    m = re.compile(rb'"((?:[^"\\]|\\.)*)"').match(data, at + len(mark) - 1) if at >= 0 else None
    try:
        return json.loads(m.group(0)) if m else None
    except ValueError:
        return None


def first_value(data: bytes, key: bytes) -> Any:
    """The value of the first `"key":"…"` in a transcript's bytes, or None."""
    m = re.search(rb'"%s":("(?:[^"\\]|\\.)*")' % key, data)
    return json.loads(m.group(1)) if m else None


def tail_lines(path: str, size: int = 1024 * 1024) -> list[bytes]:
    """The lines of the last `size` bytes of a file (without the first, which may be cut); [] if it can't be read."""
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


# ---- Codex

def codex_state_db() -> str:
    """Codex's thread table."""
    return f"{home()}/.codex/state_5.sqlite"


def database(path: str, query: str, args: Iterable = (), extra: str = "") -> list[dict]:
    """Rows of a SQLite file, read-only; [] if it doesn't exist. While its program opens or closes it, a database can refuse a
    reader: then it is read as the file is. A failure is raised as RuntimeError, never taken for "no rows"."""
    if not os.path.exists(path):
        return []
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


def codex_log(path: str | None) -> str | None:
    """Where a Codex transcript is now: where the thread table says, packed (.zst), or moved to archived_sessions; None if gone."""
    if not path:
        return None
    moved = path.replace("/sessions/", "/archived_sessions/")
    flat = f"{home()}/.codex/archived_sessions/{os.path.basename(path)}"
    return next((p for p in (path, f"{path}.zst", moved, f"{moved}.zst", flat, f"{flat}.zst") if os.path.exists(p)), None)


def codex_lines(path: str | None) -> list[bytes]:
    """The lines of a Codex transcript, unpacked if it is .zst; [] if it can't be read."""
    if not path:
        return []
    try:
        if path.endswith(".zst"):
            zstd = shutil.which("zstd") or "/opt/homebrew/bin/zstd"
            return subprocess.run([zstd, "-dc", path], capture_output=True, timeout=10).stdout.split(b"\n")
        with open(path, "rb") as h:
            return h.read().split(b"\n")
    except (OSError, subprocess.SubprocessError):
        return []


def codex_session_files(packed: bool = False) -> list[str]:
    """The transcripts under ~/.codex/sessions, newest first; packed also lists the .zst ones."""
    found = []
    for path in glob.glob(f"{home()}/.codex/sessions/**/*.jsonl*", recursive=True):
        if path.endswith(".jsonl") or packed and path.endswith(".jsonl.zst"):
            try:
                found.append((os.path.getmtime(path), path))
            except OSError:
                pass
    return [p for _, p in sorted(found, reverse=True)]


def codex_thread_names() -> dict[str, str | None]:
    """Session id -> the name a person gave it, from ~/.codex/session_index.jsonl."""
    names: dict[str, str | None] = {}
    try:
        with open(f"{home()}/.codex/session_index.jsonl") as h:
            for line in h:
                d = json.loads(line)
                names[d["id"]] = d.get("thread_name")
    except (OSError, ValueError, KeyError):
        pass
    return names


def codex_open_rollout(pid: int) -> str | None:
    """The transcript a running codex process has open (lsof), or None."""
    opened = subprocess.run(["lsof", "-a", "-p", str(pid), "-Fn"], capture_output=True, text=True, errors="replace").stdout.splitlines()
    return next((x[1:] for x in opened if x.startswith("n") and "/.codex/sessions/" in x and x.endswith(".jsonl")), None)
