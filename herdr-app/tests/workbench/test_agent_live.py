"""agent-live.py on made-up transcripts in a temporary HOME. Run: python3 test_agent_live.py"""
import importlib.util, json, os, tempfile, time, unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "mods/workbench/agent-live.py"
SID = "11111111-1111-4111-8111-111111111111"


def load(home):
    os.environ["HOME"], os.environ["AGENT_LIVE_STATE"] = str(home), str(home / "state")
    spec = importlib.util.spec_from_file_location("agent_live", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def iso(ms):
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(ms / 1000)) + ".000Z"


def use(tid, name, **inp):
    return {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": tid, "name": name, "input": inp}]}}


def result(tid, at, **res):
    return {"type": "user", "timestamp": iso(at), "message": {"content": [{"tool_use_id": tid, "type": "tool_result"}]}, "toolUseResult": res}


def notice(task):
    return {"type": "user", "message": {"content": f"<task-notification>\n<task-id>{task}</task-id>\n<status>completed</status>"}}


class Live(unittest.TestCase):
    def setUp(self):
        self.home = Path(os.path.realpath(tempfile.mkdtemp()))
        self.m = load(self.home)
        self.dir = self.home / ".claude/projects/-w"
        (self.dir / SID / "subagents").mkdir(parents=True)
        self.log = self.dir / f"{SID}.jsonl"
        self.now = int(time.time() * 1000)
        self.log.write_text("")

    def write(self, *records):
        with self.log.open("a") as f:
            for r in records:
                f.write(json.dumps(r, separators=(",", ":")) + "\n")

    def tasks(self, since=0):
        return {t["id"]: t for t in self.m.claude_tasks(str(self.log), SID, since)}

    def test_running_background_work_is_listed(self):
        self.write(use("u1", "Bash", command="npm run dev", description="dev server", run_in_background=True),
                   result("u1", self.now, backgroundTaskId="b1", backgroundOutputPath="/tmp/t/tasks/b1.output"),
                   use("u2", "Monitor", description="watch CI"), result("u2", self.now, taskId="m1", timeoutMs=600000),
                   use("u3", "ScheduleWakeup", reason="check the deploy"), result("u3", self.now, scheduledFor=self.now + 600000),
                   use("u4", "CronCreate", prompt="pull main"), result("u4", self.now, id="c1", humanSchedule="every hour", recurring=True))
        got = self.tasks()
        self.assertEqual({k: (t["kind"], t["title"]) for k, t in got.items()},
                         {"b1": ("shell", "dev server"), "m1": ("monitor", "watch CI"), "u3": ("wakeup", "check the deploy"), "c1": ("cron", "pull main")})
        self.assertEqual(got["m1"]["file"], "/tmp/t/tasks/m1.output")

    def test_ended_stopped_and_deleted_work_is_gone(self):
        self.write(use("u1", "Bash", command="a", run_in_background=True), result("u1", self.now, backgroundTaskId="b1"),
                   use("u2", "Bash", command="b", run_in_background=True), result("u2", self.now, backgroundTaskId="b2"),
                   use("u3", "CronCreate", prompt="p"), result("u3", self.now, id="c1", humanSchedule="hourly", recurring=True),
                   notice("b1"), {"type": "user", "message": {"content": "Successfully stopped task: b2"}}, use("u4", "CronDelete", id="c1"))
        self.assertEqual(self.tasks(), {})

    def test_reading_goes_on_from_where_it_stopped(self):
        self.write(use("u1", "Bash", command="a", run_in_background=True), result("u1", self.now, backgroundTaskId="b1"))
        self.assertIn("b1", self.tasks())
        self.write(notice("b1"))
        self.assertEqual(self.tasks(), {})

    def test_shells_from_before_the_process_started_are_gone(self):
        self.write(use("u1", "Bash", command="a", run_in_background=True), result("u1", self.now - 3600000, backgroundTaskId="b1"))
        self.assertEqual(self.tasks(since=self.now - 60000), {})

    def test_only_the_latest_wakeup_counts(self):
        self.write(use("u1", "ScheduleWakeup", reason="first"), result("u1", self.now, scheduledFor=self.now + 60000),
                   use("u2", "ScheduleWakeup", reason="second"), result("u2", self.now, scheduledFor=self.now + 120000))
        self.assertEqual([t["title"] for t in self.tasks().values()], ["second"])

    def test_a_persistent_monitor_outlives_its_timeout(self):
        self.write(use("u1", "Monitor", description="tail the log"), result("u1", self.now - 3600000, taskId="m1", timeoutMs=1800000, persistent=True))
        self.assertIn("m1", self.tasks())

    def test_session_only_work_of_an_earlier_process_is_gone(self):
        self.write(use("u1", "CronCreate", prompt="p"), result("u1", self.now - 3600000, id="c1", humanSchedule="hourly", recurring=True, durable=False),
                   use("u2", "CronCreate", prompt="q"), result("u2", self.now - 3600000, id="c2", humanSchedule="hourly", recurring=True, durable=True))
        self.assertEqual(list(self.tasks(since=self.now - 60000)), ["c2"])

    def test_a_notice_ends_only_its_own_task(self):
        self.write(use("u1", "Bash", command="a", run_in_background=True), result("u1", self.now, backgroundTaskId="b1"),
                   use("u2", "Bash", command="b", run_in_background=True), result("u2", self.now, backgroundTaskId="b2"),
                   {"type": "user", "message": {"content": "<task-notification><task-id>b1</task-id><status>completed</status></task-notification> "
                                                          "<task-notification><task-id>b2</task-id><event>still going</event></task-notification>"}})
        self.assertEqual(list(self.tasks()), ["b2"])

    def test_running_subagents_are_listed_finished_ones_not(self):
        sub = self.dir / SID / "subagents"
        for aid, finished in (("a1", False), ("a2", True)):
            (sub / f"agent-{aid}.jsonl").write_text("{}\n")
            (sub / f"agent-{aid}.meta.json").write_text(json.dumps({"agentType": "explore", "description": f"look {aid}", "finished": finished}))
        self.assertEqual({k: (t["kind"], t["title"]) for k, t in self.tasks().items()}, {"a1": ("subagent", "look a1")})

    def test_codex_rollout_gives_model_effort_and_context(self):
        rollout = self.home / "rollout.jsonl"
        rollout.write_text("\n".join(json.dumps(r) for r in (
            {"type": "turn_context", "payload": {"model": "gpt-6.3-astra", "effort": "high"}},
            {"timestamp": iso(self.now), "type": "event_msg", "payload": {"type": "token_count", "info": {"last_token_usage": {"total_tokens": 41420}, "model_context_window": 828400}}})) + "\n")
        info = self.m.codex_info(str(rollout))
        self.assertEqual([info["model"], info["effort"], info["ctx"], info["replyAt"]], ["GPT-6.3-Astra", "high", 5, self.now // 1000 * 1000])

    def test_model_names_read_as_people_say_them(self):
        self.assertEqual([self.m.model_name(x) for x in ("claude-opus-5-5", "claude-haiku-4-5-20251001", "claude-sonnet-5-5[1m]", "claude-fable-5-2", "local-qwen")],
                         ["Opus 5.5", "Haiku 4.5", "Sonnet 5.5", "Fable 5.2", "local-qwen"])


if __name__ == "__main__":
    unittest.main()
