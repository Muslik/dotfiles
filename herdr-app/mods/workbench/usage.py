#!/usr/bin/env python3
"""Agents' plan limits for the Workbench usage bar, as one JSON object on stdout.

Asked of the CLIs themselves; they authenticate on their own, nothing here reads a token, no turn starts:
claude: `claude -p --safe-mode` answers the `get_usage` control request.
codex:  `codex app-server` answers `account/rateLimits/read`.
When a CLI doesn't answer: claude falls back to what ~/.claude/hooks/usage-writer.py kept from the status line,
codex to the last rate_limits in its newest session file.
Each window: used percent, when it resets (epoch seconds), and when it was read ("at").
"""
import glob
import json
import os
import shutil
import subprocess
import threading
import time
from datetime import datetime

APP = os.path.expanduser(os.environ.get("HERDR_APP_HOME", "~/.config/herdr-app"))
FNM_DEFAULT = os.path.expanduser("~/.local/share/fnm/aliases/default/bin")


def binary(name):
    found = shutil.which(name)
    if found:
        return found
    for d in (FNM_DEFAULT, os.path.expanduser("~/.local/bin"), "/opt/homebrew/bin"):
        path = os.path.join(d, name)
        if os.access(path, os.X_OK):
            return path
    return None


def ask(argv, messages, done, timeout=15):
    """Starts argv, writes the JSON lines, returns the first stdout line done() accepts, or None."""
    try:
        env = {**os.environ, "PATH": os.pathsep.join([os.path.dirname(argv[0]), os.environ.get("PATH", "")])}
        p = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, cwd="/tmp", env=env)
    except OSError:
        return None
    timer = threading.Timer(timeout, p.kill)
    timer.start()
    try:
        p.stdin.write("".join(json.dumps(m) + "\n" for m in messages))
        p.stdin.flush()
        for line in p.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if done(msg):
                return msg
        return None
    except OSError:
        return None
    finally:
        timer.cancel()
        p.kill()
        p.wait()


def epoch(value):
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return int(value)
    try:
        return int(datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp())
    except ValueError:
        return None


def claude_live():
    exe = binary("claude")
    if not exe:
        return None
    msg = ask([exe, "-p", "--safe-mode", "--no-session-persistence", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"],
              [{"type": "control_request", "request_id": "herdr-usage", "request": {"subtype": "get_usage", "skip_behaviors": True}}],
              lambda m: m.get("type") == "control_response")
    res = (msg or {}).get("response") or {}
    if res.get("subtype") != "success":
        return None
    limits = (res.get("response") or {}).get("rate_limits") or {}
    windows = []
    for key, label in (("five_hour", "5h"), ("seven_day", "wk")):
        w = limits.get(key)
        if w and w.get("utilization") is not None:
            windows.append({"label": label, "used": float(w.get("utilization_precise", w["utilization"])), "resets_at": epoch(w.get("resets_at"))})
    return {"at": int(time.time()), "windows": windows} if windows else None


def codex_live():
    exe = binary("codex")
    if not exe:
        return None
    msg = ask([exe, "app-server"],
              [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"clientInfo": {"name": "herdr-usage", "version": "1.0"}}},
               {"jsonrpc": "2.0", "method": "initialized"},
               {"jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read", "params": {}}],
              lambda m: m.get("id") == 2)
    limits = ((msg or {}).get("result") or {}).get("rateLimits") or {}
    windows = []
    for key, label in (("primary", "5h"), ("secondary", "wk")):
        w = limits.get(key)
        if w and w.get("usedPercent") is not None:
            windows.append({"label": label, "used": float(w["usedPercent"]), "resets_at": epoch(w.get("resetsAt"))})
    return {"at": int(time.time()), "windows": windows} if windows else None


def claude_saved():
    d = None
    for _ in range(3):  # a writer may be mid-replace; read again
        try:
            with open(os.path.join(APP, "data/usage-claude.json")) as f:
                d = json.load(f)
            break
        except (OSError, ValueError):
            time.sleep(0.05)
    if not d:
        return None
    windows = []
    for key, label in (("five_hour", "5h"), ("seven_day", "wk")):
        w = d.get(key)
        if w and w.get("used_percentage") is not None:
            windows.append({"label": label, "used": float(w["used_percentage"]), "resets_at": w.get("resets_at")})
    return {"at": d.get("at"), "windows": windows} if windows else None


def codex_saved():
    def mtime(path):
        try:
            return os.path.getmtime(path)
        except OSError:
            return 0

    files = glob.glob(os.path.expanduser("~/.codex/sessions/*/*/*/*.jsonl*"))
    for path in sorted(files, key=mtime, reverse=True)[:5]:
        try:
            if path.endswith(".zst"):
                text = subprocess.run(["zstd", "-dc", path], capture_output=True, text=True, timeout=10).stdout
            else:
                with open(path) as f:
                    text = f.read()
        except (OSError, subprocess.SubprocessError):
            continue
        for line in reversed(text.splitlines()):
            if '"rate_limits"' not in line:
                continue
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            limits = (rec.get("payload") or {}).get("rate_limits") or rec.get("rate_limits")
            if not limits:
                continue
            windows = []
            for key, label in (("primary", "5h"), ("secondary", "wk")):
                w = limits.get(key)
                if w and w.get("used_percent") is not None:
                    windows.append({"label": label, "used": float(w["used_percent"]), "resets_at": w.get("resets_at")})
            if windows:
                return {"at": int(mtime(path)), "windows": windows}
    return None


def both():
    out = {}
    jobs = [threading.Thread(target=lambda k=k, f=f: out.__setitem__(k, f())) for k, f in (("claude", claude_live), ("codex", codex_live))]
    for j in jobs:
        j.start()
    for j in jobs:
        j.join()
    return {"claude": out.get("claude") or claude_saved(), "codex": out.get("codex") or codex_saved()}


print(json.dumps(both()))
