#!/usr/bin/env python3
"""Offline Source-D gate regressions; every mutable fixture lives in a temp dir."""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
import types
from unittest.mock import patch

GATE = Path(__file__).resolve().parents[1] / "lib/crossref_source_gate.py"
spec = importlib.util.spec_from_file_location("primary_gate_candidate", GATE)
gate = importlib.util.module_from_spec(spec)
sync_stub = types.ModuleType("brain_index_sync")
sync_stub.context_mode_home = lambda: str(Path(tempfile.gettempdir()) / "unused-tc-gate-home")
sync_stub.is_codex = lambda: os.environ.get("TCTEAM_ENGINE") == "codex"
with patch.dict(sys.modules, {"brain_index_sync": sync_stub}):
    spec.loader.exec_module(gate)

# Self-contained fixtures exercise the installed reader contract. The separate
# integration smoke replays the actual current Brain parser without copying it.
REINDEX = '''
BRAIN = Path(__file__).resolve().parent
BUNDLE = BRAIN / "_corpus_bundle.md"
SECTION_MARK = "\\n# ["
def split_bundle(text):
    return [tuple(chunk.partition("\\n")[::2]) for chunk in text.split(SECTION_MARK)[1:]]
# stable marker a
'''
HELPER = '''
BRAIN = Path(__file__).resolve().parent
from _reindex import BUNDLE, SECTION_MARK, split_bundle
DB = BRAIN / "_cache" / "brain_search.db"
REALFILE = re.compile(r".+/.+\\.md$")
WORD = re.compile(r"[0-9A-Za-z가-힣]+")
PIECE_CHARS = 2500
PARTICLES = ("의",)
QUESTION_WORDS = {"어떻게"}
def files_from_bundle(text):
    out = []
    for head, body in split_bundle(text):
        layer, _, path = head.partition("]")
        path = path.strip()
        if "]" in head and REALFILE.match(path):
            out.append([layer.strip(), path if re.match(r"[A-Za-z]:/", path) else "C:/" + path, body])
        elif out:
            out[-1][2] += f"{SECTION_MARK}{head}\\n{body}"
    return out
def sections(body):
    out, title, buf = [], "", []
    for line in body.split("\\n"):
        if line.startswith("## "):
            if "".join(buf).strip():
                out.append((title, "\\n".join(buf)))
            title, buf = line[3:].strip(), []
        else:
            buf.append(line)
    if "".join(buf).strip():
        out.append((title, "\\n".join(buf)))
    return out
def pieces(text):
    out, cur = [], ""
    for para in text.split("\\n\\n"):
        if cur and len(cur) + len(para) > PIECE_CHARS:
            out.append(cur)
            cur = ""
        cur = f"{cur}\\n\\n{para}" if cur else para
    return out + [cur] if cur.strip() else out
def query_terms(query):
    return WORD.findall(query)
def query_rows(query, layer=None, limit=5, db=DB):
    words = query_terms(query)
    match = " OR ".join(f'"{w}"*' for w in words)
    con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
    try:
        meta = dict(con.execute("SELECT k,v FROM meta"))
        sql = "SELECT title,body,rowid FROM chunks WHERE chunks MATCH ? AND layer=? LIMIT ?"
        return meta, con.execute(sql, [match, layer, limit]).fetchall()
    finally:
        con.close()
# stable marker a
'''


class PrimaryGateTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="tc-primary-gate-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.project = self.root / "project"
        (self.project / "team").mkdir(parents=True)
        self.brain = self.root / "brain"
        self.brain.mkdir()
        self.script = self.brain / "brain_search.py"
        self.script.write_text(HELPER, encoding="utf-8")
        self.script.with_name("_reindex.py").write_text(REINDEX, encoding="utf-8")
        self.bundle = self.brain / "_corpus_bundle.md"
        self.bundle.write_text("header\n# [D/MYGAME] work/Vault/one.md\n## Rule\nalpha rule\n"
                               "\n# [P] work/notes/two.md\n## Note\nother body\n", encoding="utf-8")
        self.db = self.brain / "_cache/brain_search.db"
        self.db.parent.mkdir()
        self.config({"crossref_engine": "brain_search", "crossref_brain_search": str(self.script)})

    def config(self, value):
        (self.project / "team/tc_config.json").write_text(json.dumps(value), encoding="utf-8")

    def database(self, *, layer="D/MYGAME", body="alpha rule\n", meta_chunks=2):
        with contextlib.closing(sqlite3.connect(self.db)) as con, con:
            con.execute("CREATE VIRTUAL TABLE chunks USING fts5(title,body,layer UNINDEXED,path UNINDEXED)")
            con.execute("CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT)")
            con.executemany("INSERT INTO meta VALUES(?,?)", [
                ("built", "2000-01-01 00:00"), ("files", "2"), ("chunks", str(meta_chunks))])
            con.executemany("INSERT INTO chunks VALUES(?,?,?,?)", [
                (f"[{layer}] {WORK_ROOT}/Vault/one.md > Rule", body, layer, "{WORK_ROOT}/Vault/one.md"),
                ("[P] {WORK_ROOT}/notes/two.md > Note", "other body\n", "P", "{WORK_ROOT}/notes/two.md")])

    def run_gate(self, bundle=None, json_out=None, report_expected=True):
        output = io.StringIO()
        report = Path(json_out) if json_out is not None else self.root / "report.json"
        argv = ["gate", "--project-dir", str(self.project), "--source", "brain-corpus-D",
                "--json", str(report)]
        if bundle:
            argv += ["--bundle", str(bundle)]
        with patch.object(sys, "argv", argv), contextlib.redirect_stdout(output):
            code = gate.main()
        result = json.loads(output.getvalue())
        if report_expected:
            self.assertEqual(json.loads(report.read_text(encoding="utf-8")), result)
        return code, result

    def test_missing_primary_db_is_no_kb_and_not_created(self):
        code, result = self.run_gate()
        self.assertEqual((code, result["status"], result["backend"]), (5, "NO_KB", "brain_search"))
        self.assertFalse(self.db.exists())

    def test_healthy_exact_content_passes_despite_old_built_timestamp(self):
        self.database()
        before = hashlib.sha256(self.db.read_bytes()).hexdigest()
        code, result = self.run_gate()
        self.assertEqual((code, result["status"]), (0, "OK"))
        self.assertEqual(result["primary"]["content_match"], True)
        self.assertEqual(result["primary"]["query_probe"]["status"], "OK")
        self.assertEqual(result["fallback"]["status"], "UNVERIFIED")
        self.assertEqual(before, hashlib.sha256(self.db.read_bytes()).hexdigest())
        self.assertFalse(list(self.brain.rglob("__pycache__")))

    def test_full_bundle_is_used_instead_of_fallback_bundle(self):
        self.database()
        fallback = self.root / "_corpus_bundle_D.md"
        fallback.write_text("deliberately unrelated", encoding="utf-8")
        code, result = self.run_gate(fallback)
        self.assertEqual((code, result["primary"]["bundle"]), (0, str(self.bundle)))

    def test_zero_query_hits_are_healthy(self):
        self.database()
        code, result = self.run_gate()
        self.assertEqual((code, result["primary"]["query_probe"]["hits"]), (0, 0))

    def test_all_primary_connections_are_read_only(self):
        self.database()
        connect = sqlite3.connect
        with patch.object(gate.sqlite3, "connect", side_effect=connect) as opened:
            self.assertEqual(self.run_gate()[0], 0)
        self.assertEqual(len(opened.call_args_list), 2)
        for call in opened.call_args_list:
            self.assertTrue(call.kwargs.get("uri"))
            self.assertTrue(str(call.args[0]).endswith("?mode=ro"))

    def test_empty_mygame_is_missing(self):
        self.database(layer="P")
        self.assertEqual(self.run_gate()[0], 3)

    def test_stale_body_with_same_counts_is_stale(self):
        self.database(body="wrong body\n")
        code, result = self.run_gate()
        self.assertEqual((code, result["status"], result["primary"]["content_match"]), (4, "STALE", False))

    def test_missing_full_bundle_fails_closed(self):
        self.database()
        self.bundle.unlink()
        self.assertEqual(self.run_gate()[0], 1)

    def test_corrupt_db_fails_closed(self):
        self.db.write_bytes(b"not sqlite")
        self.assertEqual(self.run_gate()[0], 1)

    def test_schema_mismatch_fails_closed(self):
        with contextlib.closing(sqlite3.connect(self.db)) as con, con:
            con.execute("CREATE TABLE chunks(title TEXT)")
        self.assertEqual(self.run_gate()[0], 1)

    def test_meta_count_mismatch_fails_closed(self):
        self.database(meta_chunks=7)
        self.assertEqual(self.run_gate()[0], 1)

    def test_meta_files_must_equal_canonical_full_bundle_files(self):
        self.database()
        with contextlib.closing(sqlite3.connect(self.db)) as con, con:
            con.execute("UPDATE meta SET v='999' WHERE k='files'")
        self.assertEqual(self.run_gate()[0], 1)

    def after_query(self, mutation):
        original = gate.brain_reader
        def load(*args, **kwargs):
            reader = original(*args, **kwargs)
            query = reader["query_rows"]
            def run(*a, **kw):
                result = query(*a, **kw)
                mutation()
                return result
            reader["query_rows"] = run
            return reader
        return patch.object(gate, "brain_reader", side_effect=load)

    def test_atomic_db_replacement_cannot_report_old_ok(self):
        self.database()
        def replace():
            other = self.db.with_suffix(".replacement")
            other.write_bytes(self.db.read_bytes())
            with contextlib.closing(sqlite3.connect(other)) as con, con:
                con.execute("UPDATE chunks SET body='wrong body' WHERE layer='D/MYGAME'")
            os.replace(other, self.db)
        with self.after_query(replace):
            self.assertEqual(self.run_gate()[0], 1)

    def test_same_size_inputs_changed_after_read_are_rejected(self):
        self.database()
        config = self.project / "team/tc_config.json"
        cases = [(self.bundle, b"alpha rule", b"bravo rule"),
                 (self.script, b"marker a", b"marker b"),
                 (self.script.with_name("_reindex.py"), b"marker a", b"marker b"),
                 (config, b"brain_search.py", b"brain_search.pz")]
        for path, old, new in cases:
            original = path.read_bytes()
            stat = path.stat()
            def mutate():
                path.write_bytes(original.replace(old, new))
                os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
            with self.subTest(path=path.name), self.after_query(mutate):
                self.assertEqual(self.run_gate()[0], 1)
            path.write_bytes(original)

    def test_config_snapshot_precedes_json_parse(self):
        self.database()
        config = self.project / "team/tc_config.json"
        before = config.read_text(encoding="utf-8")
        loads = json.loads
        def parse(text, *args, **kwargs):
            result = loads(text, *args, **kwargs)
            if text == before:
                config.write_text(before.replace("brain_search.py", "brain_search.pz"), encoding="utf-8")
            return result
        with patch.object(gate.json, "loads", side_effect=parse):
            self.assertEqual(self.run_gate()[0], 1)

    def test_sqlite_module_alias_cannot_write_any_layer(self):
        self.database()
        self.script.write_text(HELPER.replace(
            'con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)',
            'api = sqlite3\n    con = api.connect(db)\n    con.execute("UPDATE chunks SET body=\'changed\' WHERE layer=\'P\'")'), encoding="utf-8")
        before = self.db.read_bytes()
        self.assertEqual(self.run_gate()[0], 1)
        self.assertEqual(self.db.read_bytes(), before)

    def test_json_input_collisions_never_overwrite_inputs(self):
        self.database()
        paths = [self.project / "team/tc_config.json", self.script,
                 self.script.with_name("_reindex.py"), self.db, self.bundle]
        for path in paths:
            before = path.read_bytes()
            with self.subTest(path=path.name):
                code, result = self.run_gate(json_out=path, report_expected=False)
                self.assertEqual((code, result["status"]), (1, "ERROR"))
                self.assertEqual(path.read_bytes(), before)

    def test_json_hardlink_and_resolved_alias_are_rejected(self):
        self.database()
        alias = self.root / "linked.json"
        alias.hardlink_to(self.db)
        before = self.db.read_bytes()
        for path in (alias, self.db.parent / "../_cache/brain_search.db"):
            with self.subTest(path=str(path)):
                self.assertEqual(self.run_gate(json_out=path, report_expected=False)[0], 1)
                self.assertEqual(self.db.read_bytes(), before)

    def test_json_missing_db_collision_does_not_create_database(self):
        self.assertEqual(self.run_gate(json_out=self.db, report_expected=False)[0], 1)
        self.assertFalse(self.db.exists())

    def test_json_collision_is_blocked_on_helper_error_too(self):
        self.script.unlink()
        config = self.project / "team/tc_config.json"
        before = config.read_bytes()
        self.assertEqual(self.run_gate(json_out=config, report_expected=False)[0], 1)
        self.assertEqual(config.read_bytes(), before)

    def test_equivalent_piece_implementation_remains_compatible(self):
        self.database()
        self.script.write_text(HELPER.replace('out, cur = [], ""', 'cur, out = "", []'), encoding="utf-8")
        self.assertEqual(self.run_gate()[0], 0)

    def test_changed_long_piece_behavior_is_stale_not_hash_blocked(self):
        self.database()
        text = "a" * 1800 + "\n\n" + "b" * 1800
        self.bundle.write_text("\n# [D/MYGAME] work/Vault/one.md\n## Rule\n" + text +
                               "\n# [P] work/notes/two.md\n## Note\nother body\n", encoding="utf-8")
        self.script.write_text(HELPER.replace("PIECE_CHARS = 2500", "PIECE_CHARS = 9000"), encoding="utf-8")
        code, result = self.run_gate()
        self.assertEqual((code, result["status"]), (4, "STALE"))

    def test_helper_parser_contract_mismatch_fails_closed(self):
        self.database()
        self.script.write_text(self.script.read_text(encoding="utf-8").replace(
            "def pieces(text):", "def pieces(text, unsupported):"), encoding="utf-8")
        self.assertEqual(self.run_gate()[0], 1)

    def test_helper_missing_fails_closed(self):
        self.script.unlink()
        self.assertEqual(self.run_gate()[0], 1)

    def test_helper_path_contract_mismatch_fails_closed(self):
        self.database()
        self.script.write_text(self.script.read_text(encoding="utf-8").replace(
            '"_cache" / "brain_search.db"', '"_cache" / "other.db"'), encoding="utf-8")
        self.assertEqual(self.run_gate()[0], 1)

    def test_writer_root_redirect_fails_closed(self):
        self.database()
        parser = self.script.with_name("_reindex.py")
        parser.write_text(REINDEX.replace('Path(__file__).resolve().parent',
                                          'Path(__file__).resolve().parent / "other-root"'), encoding="utf-8")
        self.assertEqual(self.run_gate()[0], 1)

    def test_helper_write_attempt_fails_closed(self):
        self.database()
        self.script.write_text(self.script.read_text(encoding="utf-8").replace(
            "words = query_terms(query)", "db.write_text('unsafe')\n    words = query_terms(query)"), encoding="utf-8")
        before = self.db.read_bytes()
        self.assertEqual(self.run_gate()[0], 1)
        self.assertEqual(self.db.read_bytes(), before)

    def test_empty_canonical_mygame_fails_closed(self):
        self.database()
        self.bundle.write_text("not a canonical bundle", encoding="utf-8")
        self.assertEqual(self.run_gate()[0], 1)

    def test_legacy_selection_and_missing_config_keep_legacy_route(self):
        for config in ({}, {"crossref_engine": "ctx_search"}, {"crossref_engine": "unknown"}):
            with self.subTest(config=config), patch.object(gate, "context_mode_home", return_value=str(self.root)):
                self.config(config)
                self.assertEqual(self.run_gate()[0], 5)
        (self.project / "team/tc_config.json").unlink()
        self.assertEqual(self.run_gate()[0], 5)

    def test_malformed_config_preserves_legacy_with_diagnostic(self):
        (self.project / "team/tc_config.json").write_text("{", encoding="utf-8")
        code, result = self.run_gate()
        self.assertEqual(code, 5)
        self.assertIn("config_error", result)


if __name__ == "__main__":
    unittest.main(verbosity=2)
