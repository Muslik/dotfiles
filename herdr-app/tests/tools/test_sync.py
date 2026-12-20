"""tools/sync.py: which lib/ files a mod gets, and what its copies look like."""
import importlib.util
import tempfile
import unittest
from pathlib import Path

SYNC = Path(__file__).resolve().parents[2] / "tools/sync.py"
spec = importlib.util.spec_from_file_location("sync", SYNC)
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)


class LibNeeds(unittest.TestCase):
    def setUp(self):
        self.lib = Path(tempfile.mkdtemp()) / "lib"
        self.write("panels/panels.js", 'import { run } from "herdr";\n')
        self.write("panels/keymap.js", 'import { config } from "./panels.js";\n')
        self.write("ui/menu.js", 'import { config } from "../panels/keymap.js";\nexport const x = 1;\n')
        self.write("ui/unused.js", "export const y = 2;\n")

    def write(self, rel, text):
        path = self.lib / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def test_a_mod_gets_what_it_imports_and_what_that_imports(self):
        needs = sync.lib_needs(['import { x } from "./lib/ui/menu.js";'], self.lib)

        self.assertEqual(needs, {"ui/menu.js", "panels/keymap.js", "panels/panels.js"})

    def test_dynamic_and_bare_imports_count(self):
        needs = sync.lib_needs(['const m = await import("./lib/ui/unused.js");\nimport "./lib/panels/panels.js";'], self.lib)

        self.assertEqual(needs, {"ui/unused.js", "panels/panels.js"})

    def test_the_mods_own_files_and_packages_are_not_lib(self):
        needs = sync.lib_needs(['import { a } from "./reader.js";\nimport { div } from "gpui-kit";'], self.lib)

        self.assertEqual(needs, set())

    def test_a_missing_lib_file_stops_the_build(self):
        with self.assertRaises(SystemExit):
            sync.lib_needs(['import { z } from "./lib/ui/nope.js";'], self.lib)

    def test_a_lib_file_reaching_outside_lib_stops_the_build(self):
        self.write("ui/bad.js", 'import { a } from "../../mods/x/a.js";\n')

        with self.assertRaises(SystemExit):
            sync.lib_needs(['import { b } from "./lib/ui/bad.js";'], self.lib)

    def test_copies_say_where_they_come_from(self):
        copies = sync.vendored({"main.js": b'import { y } from "./lib/ui/unused.js";', "lib/old.js": b"stale"}, self.lib)

        self.assertEqual(list(copies), ["lib/ui/unused.js"])
        self.assertTrue(copies["lib/ui/unused.js"].decode().startswith("// GENERATED from lib/ui/unused.js by tools/sync.py"))


if __name__ == "__main__":
    unittest.main()
