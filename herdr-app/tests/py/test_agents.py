"""lib/py/agents.py on made-up files in a temporary HOME. Run: python3 test_agents.py"""
import json, os, sqlite3, sys, tempfile, time, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib" / "py"))
import agents

SID = "11111111-1111-4111-8111-111111111111"


class Agents(unittest.TestCase):
    def setUp(self):
        self.home = Path(os.path.realpath(tempfile.mkdtemp()))
        self.saved = {k: os.environ.get(k) for k in ("HOME", "HERDR_APP_HOME")}
        os.environ["HOME"] = str(self.home)
        os.environ.pop("HERDR_APP_HOME", None)

    def tearDown(self):
        for k, v in self.saved.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)

    def write(self, rel, text):
        path = self.home / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return str(path)

    def test_app_home(self):
        self.assertEqual(agents.app_home(), f"{self.home}/.config/herdr-app")
        os.environ["HERDR_APP_HOME"] = "~/elsewhere"
        self.assertEqual(agents.app_home(), f"{self.home}/elsewhere")

    def test_claude_live_sessions(self):
        me = os.getpid()
        self.write(".claude/sessions/1.json", json.dumps({"pid": me, "sessionId": SID, "kind": "interactive"}))
        self.write(".claude/sessions/2.json", json.dumps({"pid": me, "sessionId": "bg", "kind": "background"}))
        self.write(".claude/sessions/3.json", json.dumps({"pid": 2 ** 22 + 12345, "sessionId": "dead"}))
        self.write(".claude/sessions/4.json", "not json")
        self.write(".claude/sessions/5.json", json.dumps({"sessionId": "nopid"}))
        self.assertEqual({d["sessionId"] for d in agents.claude_live_sessions()}, {SID, "bg"})
        self.assertEqual([d["sessionId"] for d in agents.claude_live_sessions(interactive_only=True)], [SID])

    def test_claude_project_folder_and_transcripts(self):
        folder = agents.claude_project_folder("/w/my.repo_1")
        self.assertEqual(folder, f"{self.home}/.claude/projects/-w-my-repo-1")
        mine = self.write(".claude/projects/-w-my-repo-1/" + SID + ".jsonl", "{}\n")
        other = self.write(".claude/projects/-w-other/22222222.jsonl", "{}\n")
        self.assertEqual(agents.claude_transcripts("/w/my.repo_1"), [mine])
        self.assertEqual(sorted(agents.claude_transcripts()), sorted([mine, other]))
        self.assertEqual(agents.claude_transcript(SID), mine)
        self.assertIsNone(agents.claude_transcript("nope"))

    def test_subagent_logs(self):
        log = self.write(f".claude/projects/-w/{SID}.jsonl", "{}\n")
        sub = self.write(f".claude/projects/-w/{SID}/subagents/agent-1.jsonl", "{}\n")
        self.assertEqual(agents.claude_subagent_logs(log), [sub])

    def test_values_and_tail(self):
        data = b'{"cwd":"/a","x":1}\n{"cwd":"/b \\"q\\""}\n'
        self.assertEqual(agents.last_value(data, b"cwd"), '/b "q"')
        self.assertEqual(agents.first_value(data, b"cwd"), "/a")
        self.assertIsNone(agents.last_value(data, b"none"))
        path = self.write("t.jsonl", "one\ntwo\nthree\n")
        self.assertEqual(agents.tail_lines(path), [b"one", b"two", b"three", b""])
        self.assertEqual(agents.tail_lines(path, 8), [b"three", b""])
        self.assertEqual(agents.tail_lines(str(self.home / "missing")), [])

    def test_codex_session_files_newest_first(self):
        old = self.write(".codex/sessions/2026/01/01/old.jsonl", "{}\n")
        new = self.write(".codex/sessions/2026/01/02/new.jsonl", "{}\n")
        packed = self.write(".codex/sessions/2026/01/03/packed.jsonl.zst", "x")
        os.utime(old, (1, 1))
        os.utime(new, (time.time(), time.time()))
        os.utime(packed, (time.time() + 5, time.time() + 5))
        self.assertEqual(agents.codex_session_files(), [new, old])
        self.assertEqual(agents.codex_session_files(packed=True), [packed, new, old])

    def test_codex_names_log_and_lines(self):
        self.write(".codex/session_index.jsonl", json.dumps({"id": "a", "thread_name": "Fix"}) + "\n" + json.dumps({"id": "b"}) + "\n")
        self.assertEqual(agents.codex_thread_names(), {"a": "Fix", "b": None})
        rollout = self.write(".codex/archived_sessions/2026/r.jsonl", "l1\nl2\n")
        asked = f"{self.home}/.codex/sessions/2026/r.jsonl"
        self.assertEqual(agents.codex_log(asked), rollout)
        self.assertIsNone(agents.codex_log(f"{self.home}/.codex/sessions/gone.jsonl"))
        self.assertIsNone(agents.codex_log(None))
        self.assertEqual(agents.codex_lines(rollout), [b"l1", b"l2", b""])
        self.assertEqual(agents.codex_lines(None), [])
        self.assertEqual(agents.codex_lines(str(self.home / "gone.jsonl")), [])

    def test_database(self):
        path = str(self.home / "t.sqlite")
        db = sqlite3.connect(path)
        db.execute("create table t (id integer, name text)")
        db.execute("insert into t values (1, 'a')")
        db.commit()
        db.close()
        self.assertEqual(agents.database(path, "select * from t where id = ?", (1,)), [{"id": 1, "name": "a"}])
        self.assertEqual(agents.database(str(self.home / "none.sqlite"), "select 1"), [])
        with self.assertRaises(RuntimeError):
            agents.database(path, "select * from missing")
        self.assertEqual(agents.codex_state_db(), f"{self.home}/.codex/state_5.sqlite")


if __name__ == "__main__":
    unittest.main()
