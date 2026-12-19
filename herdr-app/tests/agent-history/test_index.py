"""index.py on made-up histories in a temporary HOME. Run: python3 test_index.py"""
import json, os, sqlite3, subprocess, tempfile, unittest
from pathlib import Path

INDEX = Path(__file__).resolve().parents[2] / "mods/agent-history/index.py"
A, B = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"


def line(kind, text, **more):
    return json.dumps({"parentUuid": None, "type": kind, "message": {"role": kind, "content": text, **({"model": "claude-opus-5-5"} if kind == "assistant" else {})}, "cwd": "/w/one", "gitBranch": "feat", **more}, ensure_ascii=False, separators=(",", ":"))


class Index(unittest.TestCase):
    def setUp(self):
        self.home = Path(os.path.realpath(tempfile.mkdtemp()))
        self.dir = self.home / ".claude/projects/-w-one"
        (self.dir / A / "subagents").mkdir(parents=True)
        (self.home / ".Trash").mkdir()
        self.log = self.dir / f"{A}.jsonl"
        self.log.write_text("\n".join([line("user", "<command-name>/clear</command-name>"), line("user", "Почини «сборку» (a|b)"), line("assistant", [{"type": "text", "text": "Готово: C++ \"x\""}]),
            line("user", [{"type": "tool_result", "content": "секрет инструмента"}]), json.dumps({"type": "ai-title", "aiTitle": "Сборка"}, separators=(",", ":"))]) + "\n")
        (self.dir / A / "subagents/agent-1.jsonl").write_text(line("assistant", "ok") + "\n")
        (self.dir / A / "subagents/agent-1.meta.json").write_text(json.dumps({"agentType": "debugger", "description": "Find it", "finished": True}))
        (self.dir / f"{B}.jsonl").write_text(line("user", "not answered") + "\n")

    def run_index(self, *args, ok=True):
        r = subprocess.run(["python3", str(INDEX), *args], capture_output=True, text=True, env={**os.environ, "HOME": str(self.home), "AGENT_HISTORY_CACHE": str(self.home / "cache.json")})
        self.assertEqual(r.returncode == 0, ok, r.stderr)
        return json.loads(r.stdout) if ok else r.stderr

    def test_list_and_cache(self):
        for _ in range(2):
            (s,) = self.run_index("list")["sessions"]
            self.assertEqual([s["title"], s["who"], s["text"], s["subagents"], s["branch"], s["cwd"], s["model"], s["live"]], ["Сборка", "agent", 'Готово: C++ "x"', 1, "feat", "/w/one", "claude-opus-5-5", None])
        with self.log.open("a") as f:
            f.write(line("user", "ещё") + "\n")
        self.assertEqual(self.run_index("list")["sessions"][0]["text"], "ещё")

    def test_detail(self):
        d = self.run_index("detail", "claude", A)
        self.assertEqual(d["first"], "Почини «сборку» (a|b)")
        self.assertEqual([w for w, _ in d["turns"]], ["you", "agent"])
        self.assertEqual([d["subagents"][0][k] for k in ("title", "kind", "done")], ["Find it", "debugger", True])
        self.run_index("detail", "claude", "../../etc", ok=False)

    def test_search(self):
        for text, found in (("«сборку» (a|b)", 1), ("ПОЧИНИ", 1), ('c++ "x"', 1), ("нет такого", 0)):
            self.assertEqual(len(self.run_index("search", text)), found, text)

    def test_handoff(self):
        self.assertIn("Почини", self.run_index("handoff", "claude", A, "summary")["prompt"])
        self.assertIn(str(self.log), self.run_index("handoff", "claude", A, "full")["prompt"])

    def test_trash(self):
        live = self.home / ".claude/sessions"
        live.mkdir()
        (live / "1.json").write_text(json.dumps({"pid": os.getpid(), "sessionId": A}))
        self.assertIn("running", self.run_index("trash", "claude", A, ok=False))
        (live / "1.json").unlink()
        self.run_index("trash", "claude", A)
        self.assertFalse(self.log.exists() or (self.dir / A).exists())
        self.assertEqual(sorted(p.name for p in (self.home / ".Trash").iterdir()), [A, f"{A}.jsonl"])

    def test_a_database_that_cannot_be_read(self):
        c = self.home / ".codex"
        c.mkdir()
        (c / "state_5.sqlite").write_text("not a database, and long enough to be looked at")
        got = self.run_index("list")
        self.assertEqual([s["agent"] for s in got["sessions"]], ["claude"])
        self.assertIn("can't read", got["failed"]["codex"])
        self.run_index("running", "codex", "any", ok=False)
        (c / "state_5.sqlite").unlink()
        db = sqlite3.connect(c / "state_5.sqlite")
        db.execute("pragma journal_mode=wal")
        db.execute("create table threads (id, rollout_path, name, title, first_user_message, cwd, git_branch, model, archived, preview, updated_at, updated_at_ms, source, thread_source)")
        db.execute("create table thread_spawn_edges (parent_thread_id, child_thread_id)")
        db.execute("insert into threads values ('c', '/x', null, 'T', 'Hi', '/w', null, null, 0, 'Hi', 5, 5000, 'cli', 'user')")
        db.commit()
        db.close()
        for f in c.glob("state_5.sqlite-*"):
            f.unlink()
        c.chmod(0o555)  # its -shm can't be made, as when its program has just closed it
        self.addCleanup(c.chmod, 0o755)
        self.assertEqual([s["id"] for s in self.run_index("list")["sessions"] if s["agent"] == "codex"], ["c"])

    def test_messages_are_what_people_say(self):
        self.assertEqual(self.run_index("list")["sessions"][0]["msgs"], 3)

    def test_running_codex(self):
        c = self.home / ".codex"
        (c / "sessions").mkdir(parents=True)
        bin = self.home / "codex"
        bin.write_text("#!/bin/sh\nexec 9>>\"$1\"\nsleep 20 &\nwait\n")
        bin.chmod(0o755)
        db = sqlite3.connect(c / "state_5.sqlite")
        db.execute("create table threads (id, rollout_path, name, title, first_user_message, cwd, git_branch, model, archived, preview, updated_at, updated_at_ms, source, thread_source)")
        db.execute("create table thread_spawn_edges (parent_thread_id, child_thread_id)")
        work = os.path.realpath(self.home)
        for i, cwd in (("open", "/elsewhere"), ("other", "/quiet")):
            (c / f"sessions/{i}.jsonl").write_text("{}")
            db.execute("insert into threads values (?, ?, null, 'T', 'Hi', ?, null, null, 0, 'Hi', 5, 5000, 'cli', 'user')", (i, os.path.realpath(c / f"sessions/{i}.jsonl"), cwd))
        db.commit()
        db.execute("insert into threads values ('same', ?, null, 'T', 'Hi', ?, null, null, 0, 'Hi', 5, 5000, 'cli', 'user')", (str(c / "sessions/same.jsonl"), work))
        db.commit()
        import time

        def started(*args):
            p = subprocess.Popen([str(bin), *args], cwd=work, start_new_session=True)
            self.addCleanup(lambda: (os.killpg(p.pid, 9), p.wait()) if p.poll() is None else None)
            time.sleep(0.7)
            return p

        def stop(p):
            os.killpg(p.pid, 9)
            p.wait()

        p = started(os.path.realpath(c / "sessions/open.jsonl"), "fix the mcp server")
        live = {s["id"]: bool(s["live"]) for s in self.run_index("list")["sessions"] if s["agent"] == "codex"}
        self.assertEqual(live, {"open": True, "other": False, "same": False})
        self.assertIn("close it first", self.run_index("running", "codex", "open"))
        self.assertIsNone(self.run_index("running", "codex", "other"))
        self.assertIsNone(self.run_index("running", "codex", "same"), "the program holds another session's log")
        stop(p)
        p = started("/dev/null", "resume", "other")
        self.assertIn("close it first", self.run_index("running", "codex", "other"), "started with its id in another folder")
        self.assertIn("close it first", self.run_index("running", "codex", "same"), "may be this one")
        stop(p)
        p = started("/dev/null", "fork", "other")
        self.assertIsNone(self.run_index("running", "codex", "other"), "a copy leaves the original free")
        stop(p)
        bin.write_text("#!/bin/sh\nexec 9>>\"$2\"\nsleep 20 &\nwait\n")
        p = started("serve the docs, please", os.path.realpath(c / "sessions/open.jsonl"))
        self.assertIn("close it first", self.run_index("running", "codex", "open"), "a prompt that starts like a server")
        stop(p)
        bin.write_text("#!/bin/sh\nsleep 20 &\nwait\n")
        p = started("app-server")
        self.assertIsNone(self.run_index("running", "codex", "same"))

    def test_pi_gemini_antigravity(self):
        entry = lambda **k: json.dumps(k, ensure_ascii=False, separators=(",", ":"))
        pi = self.home / ".pi/agent/sessions/--w--"
        pi.mkdir(parents=True)
        (pi / "2026_p1.jsonl").write_text("\n".join([entry(type="session", id="p1", cwd="/w/pi"), "[1]", entry(type="model_change", modelId="m"), entry(type="message", message={"role": "user", "content": [{"type": "text", "text": "Вопрос"}]}),
            entry(type="message", message={"role": "toolResult", "content": [{"type": "text", "text": "tool"}]}), entry(type="message", message={"role": "assistant", "content": [{"type": "thinking", "thinking": "hm"}, {"type": "text", "text": "Ответ pi"}]}), '{"type":"mess']))
        import hashlib
        (self.home / ".gemini").mkdir()
        (self.home / ".gemini/projects.json").write_text(entry(projects={"/w/hashed": "x"}))
        for folder, name, messages in ((hashlib.sha256(b"/w/hashed").hexdigest(), "session-a.json", [("user", "Привет"), ("gemini", "Ответ gemini")]), ("named", "session-b.json", [("user", "never answered")])):
            chats = self.home / ".gemini/tmp" / folder / "chats"
            chats.mkdir(parents=True)
            (chats / name).write_text(json.dumps({"sessionId": name[8], "messages": [{"id": str(i), "type": k, "content": t, "model": "g"} for i, (k, t) in enumerate(messages)]}, indent=1))
        (chats / "session-c.jsonl").write_text("\n".join([entry(sessionId="c", kind="main"), entry(**{"$set": {"messages": [{"id": "1", "type": "user", "content": [{"text": "<session_context> x"}]}]}}), entry(id="2", type="user", content=[{"text": "Hi"}]), entry(id="3", type="gemini", content="Yo"), entry(id="4", type="user", content="taken back"), entry(**{"$rewindTo": "4"}), '{"id":"5","ty']))
        (chats.parent / ".project_root").write_text("/w/named")
        agy = self.home / ".gemini/antigravity-cli/conversations"
        agy.mkdir(parents=True)
        (agy / "g1.db").write_text("")
        (agy.parent / "history.jsonl").write_text(entry(display="Do it", workspace="/w/agy", conversationId="g1") + "\n")
        got = {s["id"]: s for s in self.run_index("list")["sessions"]}
        self.assertEqual([got["p1"][k] for k in ("title", "text", "who", "msgs", "cwd", "model")], ["Вопрос", "Ответ pi", "agent", 2, "/w/pi", "m"])
        self.assertEqual([got["a"][k] for k in ("title", "text", "msgs", "cwd", "model")], ["Привет", "Ответ gemini", 2, "/w/hashed", "g"])
        self.assertEqual([got["c"][k] for k in ("title", "text", "cwd")], ["Hi", "Yo", "/w/named"])
        self.assertEqual([got["g1"][k] for k in ("title", "cwd")], ["Do it", "/w/agy"])
        self.assertNotIn("b", got)
        self.assertEqual(self.run_index("detail", "pi", "p1")["turns"], [["you", "Вопрос"], ["agent", "Ответ pi"]])
        self.assertEqual(self.run_index("search", "ответ"), ["pi:p1", "gemini:a"])
        self.run_index("trash", "gemini", "a")
        self.assertEqual([p.name for p in (self.home / ".Trash").iterdir()], ["session-a.json"])
        self.assertNotIn("a", {s["id"] for s in self.run_index("list")["sessions"]})

    def test_projects(self):
        root = os.path.realpath(self.home)
        git = lambda *a, cwd: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *a], cwd=cwd, check=True, capture_output=True)
        os.makedirs(f"{root}/app/src")
        git("init", "-q", cwd=f"{root}/app")
        git("commit", "-q", "--allow-empty", "-m", "x", cwd=f"{root}/app")
        git("worktree", "add", "-q", f"{root}/elsewhere", cwd=f"{root}/app")
        for i, (cwd, name) in enumerate(((f"{root}/app/src", "app"), (f"{root}/elsewhere", "app"), (f"{root}/.worktrees/app-1234567/gone", "app"), (f"{root}/app/.claude/worktrees/gone", "app"), ("/tmp/x", "Temporary folders"), ("/nowhere/lib", "lib"))):
            (self.dir / f"{i}.jsonl").write_text(line("user", "q", cwd=cwd) + "\n" + line("assistant", [{"type": "text", "text": name}], cwd=cwd) + "\n")
        got = [s for s in self.run_index("list")["sessions"] if s["id"] != A]
        self.assertEqual(len(got), 6)
        for s in got:
            self.assertEqual(s["projectName"], s["text"], s["cwd"])
        self.assertEqual({s["project"] for s in got if s["text"] == "app"}, {f"{root}/app"})
        os.makedirs(f"{root}/plain/sub")
        for name, begun, now in (("moved", f"{root}/app", f"{root}/plain"), ("deeper", f"{root}/plain", f"{root}/plain/sub")):
            (self.dir / f"{name}.jsonl").write_text(line("user", "q", cwd=begun) + "\n" + line("assistant", [{"type": "text", "text": name}], cwd=now, gitBranch="HEAD") + "\n")
        got = {s["id"]: s for s in self.run_index("list")["sessions"]}
        self.assertEqual([(got[n]["projectName"], got[n]["branch"]) for n in ("moved", "deeper")], [("plain", None)] * 2)

    def test_codex_and_opencode(self):
        c = self.home / ".codex"
        (c / "sessions").mkdir(parents=True)
        log = c / "sessions/r.jsonl"
        say = lambda role, kind, text: json.dumps({"type": "response_item", "payload": {"type": "message", "role": role, "content": [{"type": kind, "text": text}]}}, separators=(",", ":"))
        log.write_text("\n".join([say("user", "input_text", "<environment_context>x"), say("user", "input_text", "Hi"), say("assistant", "output_text", "Hello")]))
        subprocess.run(["zstd", "-q", "--rm", str(log)], check=True)
        db = sqlite3.connect(c / "state_5.sqlite")
        db.execute("create table threads (id, rollout_path, name, title, first_user_message, cwd, git_branch, model, archived, preview, updated_at, updated_at_ms, source, thread_source, agent_role, agent_nickname)")
        db.execute("create table thread_spawn_edges (parent_thread_id, child_thread_id)")
        row = lambda i, source: (i, str(log), None, "Greeting", "Hi", "/w/two", "main", "gpt", 1, "Hi", 5, 5000, source, "user", None, None)
        db.executemany(f"insert into threads values ({','.join('?' * 16)})", [row("c1", "cli"), row("c2", "exec")])
        db.commit()
        o = self.home / ".local/share/opencode"
        o.mkdir(parents=True)
        db = sqlite3.connect(o / "opencode.db")
        db.executescript("create table session (id, parent_id, title, directory, model, agent, time_updated, time_archived); create table message (id, session_id, data); create table part (id, message_id, session_id, time_created, data);")
        db.execute("insert into session values ('o1', null, 'Open', '/w/three', null, null, 7000, null)")
        for i, (role, text) in enumerate([("user", "Вопрос 100%"), ("assistant", "Ответ")]):
            db.execute("insert into message values (?, 'o1', ?)", (i, json.dumps({"role": role})))
            db.execute("insert into part values (?, ?, 'o1', ?, ?)", (i, i, i, json.dumps({"type": "text", "text": text}, ensure_ascii=False)))
        db.commit()
        got = {s["agent"]: s for s in self.run_index("list")["sessions"]}
        self.assertEqual([got["codex"][k] for k in ("id", "archived", "title")], ["c1", True, "Greeting"])
        self.assertEqual([got["opencode"][k] for k in ("text", "who", "msgs")], ["Ответ", "agent", 2])
        self.assertEqual(self.run_index("detail", "codex", "c1")["turns"], [["you", "Hi"], ["agent", "Hello"]])
        self.assertEqual(self.run_index("detail", "opencode", "o1")["first"], "Вопрос 100%")
        self.assertEqual(self.run_index("search", "hello"), ["codex:c1"])
        self.assertEqual(self.run_index("search", "100%"), ["opencode:o1"])


if __name__ == "__main__":
    unittest.main()
