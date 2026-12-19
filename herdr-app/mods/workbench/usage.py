#!/usr/bin/env python3
"""Agents' plan limits for the Workbench usage bar, as one JSON object on stdout.

claude: what ~/.claude/hooks/usage-writer.py kept from Claude Code's status line input.
codex:  the last rate_limits in the newest Codex session file (.jsonl or .jsonl.zst).
Each window: used percent, when it resets (epoch seconds), and when it was read ("at").
"""
import glob
import json
import os
import subprocess
import time

APP = os.path.expanduser(os.environ.get("HERDR_APP_HOME", "~/.config/herdr-app"))


def claude():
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


def codex():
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


print(json.dumps({"claude": claude(), "codex": codex()}))
