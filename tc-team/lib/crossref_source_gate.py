#!/usr/bin/env python3
"""crossref_source_gate.py — 대조 착수 전 '뇌 색인이 실제로 보이는가'를 결정론 확인한다.

왜 있나 (2026-08-23 진단):
  context-mode 지식베이스는 프로젝트 디렉터리마다 갈린다 —
      <엔진 home>/context-mode/content/<project hash>.db
  Claude는 기존 raw 경로 해시, Codex 네이티브 context-mode는 정규화·case-fold 해시다.
  체인은 대조 에이전트를 {PROJECT_ROOT} 에서 돌리는데 뇌(brain-corpus-D)는
  {WORK_ROOT} KB 에만 색인돼 있었다. 그래서 질의가 아무리 정확해도 전량 "No results found" 였고,
  그 결과가 §1.6 의 정상 경로인 '무적중 → 전 항목 keep' 과 **같은 출력으로 뭉개져** 1년 가까이 안 보였다.
  이 게이트는 그 둘을 갈라놓는다: "찾아봤는데 없다"(정상) vs "찾아볼 곳이 없었다"(결함).

  ⚠ 이 게이트가 없으면 A(양쪽 색인)를 해도 다음에 KB가 갈리는 순간 똑같이 조용히 0이 된다.

usage:
  python crossref_source_gate.py --project-dir <dir> --source <label> [--bundle <path>] [--json <out>]

exit code:
  0  OK        — 색인 존재 + (번들 대비) 최신
  3  MISSING   — 그 KB 에 해당 source 없음
  4  STALE     — 번들이 색인보다 새로움(재색인 필요)
  5  NO_KB     — KB 파일 자체가 없음
  1  오류
"""
import argparse
import ast
import contextlib
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
from types import SimpleNamespace

from brain_index_sync import context_mode_home, is_codex


def file_snapshot(path: Path) -> tuple[bytes, tuple]:
    """Capture bytes plus identity/stat/hash, rejecting a change during the read."""
    resolved = str(path.resolve())
    def identity(stat):
        # Windows path.stat/fstat can expose different ctime semantics. Compare
        # ctime through path.stat only; handle identity/mtime stay comparable.
        return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns
    try:
        initial = path.stat()
        before = identity(initial)
    except FileNotFoundError:
        return b"", (resolved, None)
    with path.open("rb") as stream:
        opened = identity(os.fstat(stream.fileno()))
        content = stream.read()
        closed = identity(os.fstat(stream.fileno()))
    final = path.stat()
    if (before != opened or opened != closed or closed != identity(final) or
        initial.st_ctime_ns != final.st_ctime_ns or resolved != str(path.resolve())):
        raise ValueError(f"input changed while reading: {path}")
    return content, (resolved, *closed, final.st_ctime_ns, hashlib.sha256(content).hexdigest())


def readonly_connection(db: Path) -> sqlite3.Connection:
    """Every helper alias opens this canonical DB with independent write barriers."""
    con = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)
    con.execute("PRAGMA query_only=ON")
    def authorize(action, first, second, database, trigger):
        if action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION,
                      sqlite3.SQLITE_RECURSIVE):
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_PRAGMA and (first == "table_info" or
            (first in {"integrity_check", "data_version"} and second is None)):
            return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY
    con.set_authorizer(authorize)
    return con


def reject_output_collision(output: Path, inputs: list[Path]) -> None:
    for source in inputs:
        if (output.resolve() == source.resolve() or
            (output.exists() and source.exists() and output.samefile(source))):
            raise ValueError(f"JSON output collides with protected input: {source}")


def brain_reader(script: Path, script_text: str | None = None,
                 parser_text: str | None = None) -> dict:
    """Load only the installed reader functions, never its CLI/build/semantic code.

    This is a bounded contract for brain_search.py, not a context-mode adapter.
    Literal constants and pure functions are reused so bundle parsing stays canonical.
    """
    tree = ast.parse(script.read_text(encoding="utf-8") if script_text is None else script_text,
                     filename=str(script))
    writer = ast.parse(script.with_name("_reindex.py").read_text(encoding="utf-8")
                       if parser_text is None else parser_text)

    def node(tree, name):
        found = [n for n in tree.body if
                 (isinstance(n, ast.FunctionDef) and n.name == name) or
                 (isinstance(n, ast.Assign) and len(n.targets) == 1 and
                  isinstance(n.targets[0], ast.Name) and n.targets[0].id == name)]
        if len(found) != 1:
            raise ValueError(f"brain_search reader contract: {name}")
        return found[0]

    # Resolve the actual primary build source; --bundle belongs to the ctx fallback.
    for source, name, expression in (
        (tree, "BRAIN", "Path(__file__).resolve().parent"),
        (tree, "DB", "BRAIN / '_cache' / 'brain_search.db'"),
        (writer, "BRAIN", "Path(__file__).resolve().parent"),
        (writer, "BUNDLE", "BRAIN / '_corpus_bundle.md'"),
    ):
        if ast.dump(node(source, name).value) != ast.dump(ast.parse(expression, mode="eval").body):
            raise ValueError(f"brain_search path contract: {name}")
    imports = [n for n in tree.body if isinstance(n, ast.ImportFrom) and n.module == "_reindex"]
    if not any(n.level == 0 and {a.name: a.asname for a in n.names} ==
               {"BUNDLE": None, "SECTION_MARK": None, "split_bundle": None} for n in imports):
        raise ValueError("brain_search canonical parser import contract")
    brain = script.resolve().parent
    db = brain / "_cache/brain_search.db"
    # The helper receives no mutable SQLite module, including through aliases.
    connections = []
    def connect(*args, **kwargs):
        con = readonly_connection(db)
        connections.append(con)
        return con
    api = SimpleNamespace(connect=connect)
    ns = {"BRAIN": brain, "DB": db, "BUNDLE": brain / "_corpus_bundle.md",
          "re": re, "sqlite3": api, "_connections": connections}
    # Explicit builtins keep extracted helpers away from file/process/import APIs.
    ns["__builtins__"] = {"tuple": tuple, "list": list, "dict": dict, "len": len,
                           "int": int, "str": str, "ValueError": ValueError}
    for name in ("PIECE_CHARS", "PARTICLES", "QUESTION_WORDS"):
        ns[name] = ast.literal_eval(node(tree, name).value)
    if not isinstance(ns["PIECE_CHARS"], int) or ns["PIECE_CHARS"] <= 0 or not all(
        isinstance(x, str) for n in ("PARTICLES", "QUESTION_WORDS") for x in ns[n]
    ):
        raise ValueError("brain_search reader constants contract")
    ns["SECTION_MARK"] = ast.literal_eval(node(writer, "SECTION_MARK").value)
    if not isinstance(ns["SECTION_MARK"], str) or not ns["SECTION_MARK"]:
        raise ValueError("brain_search section marker contract")
    for name in ("REALFILE", "WORD"):
        value = node(tree, name).value
        if not (isinstance(value, ast.Call) and ast.unparse(value.func) == "re.compile" and
                len(value.args) == 1 and not value.keywords):
            raise ValueError(f"brain_search regex contract: {name}")
        ns[name] = re.compile(ast.literal_eval(value.args[0]))
    functions = []
    methods = {"partition", "split", "strip", "match", "append", "lstrip", "startswith",
               "join", "findall", "endswith", "fromkeys", "exists", "as_posix",
               "execute", "get", "fetchall", "close", "connect"}
    signatures = {"split_bundle": ["text"], "files_from_bundle": ["text"],
                  "sections": ["body"], "pieces": ["text"], "query_terms": ["query"],
                  "query_rows": ["query", "layer", "limit", "db"]}
    for name, args in signatures.items():
        fn = node(writer if name == "split_bundle" else tree, name)
        if (not isinstance(fn, ast.FunctionDef) or [a.arg for a in fn.args.args] != args or
            fn.args.posonlyargs or fn.args.kwonlyargs or fn.args.vararg or fn.args.kwarg or
            fn.decorator_list or fn.returns or any(a.annotation for a in fn.args.args)):
            raise ValueError(f"brain_search function contract: {name}")
        for part in ast.walk(fn):
            if isinstance(part, (ast.Import, ast.ImportFrom, ast.Global, ast.Nonlocal)):
                raise ValueError(f"brain_search impure reader: {name}")
            if isinstance(part, ast.Call):
                if isinstance(part.func, ast.Name) and part.func.id not in {
                    *ns["__builtins__"], "split_bundle", "query_terms"
                }:
                    raise ValueError(f"brain_search reader call contract: {name}")
                if isinstance(part.func, ast.Attribute) and part.func.attr not in methods:
                    raise ValueError(f"brain_search reader method contract: {name}")
        functions.append(fn)
    exec(compile(ast.Module(body=functions, type_ignores=[]), str(script), "exec"), ns)
    return ns


def primary_gate(a: argparse.Namespace, config: dict,
                 config_snapshot: tuple[bytes, tuple] | None = None) -> int:
    """Read-only primary health + exact D/MYGAME source-content freshness proof."""
    primary = {"status": None, "layer": "D/MYGAME"}
    out = {"project_dir": a.project_dir, "source": a.source, "backend": "brain_search",
           "status": None, "primary": primary,
           "fallback": {"backend": "ctx_search", "status": "UNVERIFIED", "availability": None,
                        "reason": "Legacy ctx fallback readiness was not checked"}}
    config_path = Path(a.project_dir) / "team/tc_config.json"
    protected = [config_path]
    snapshots = {}
    reader = None

    def finish(status, code):
        try:
            for path, (_, fingerprint) in snapshots.items():
                if file_snapshot(path)[1] != fingerprint:
                    raise ValueError(f"input changed during verification: {path}")
            primary["input_snapshot"] = {"status": "STABLE", "count": len(snapshots),
                                         "sha256": {str(p): s[1][-1] if len(s[1]) > 2 else None
                                                    for p, s in snapshots.items()}}
        except (OSError, ValueError) as error:
            primary["error"] = str(error)
            primary["input_snapshot"] = {"status": "CHANGED"}
            status, code = "ERROR", 1
        if a.json_out:
            try:
                reject_output_collision(Path(a.json_out), protected)
            except (OSError, ValueError) as error:
                primary["error"] = str(error)
                out["status"] = primary["status"] = "ERROR"
                print(json.dumps(out, ensure_ascii=False))
                return 1
        out["status"] = primary["status"] = status
        if a.json_out:
            # Atomic replacement also avoids truncating a hardlink created after
            # the collision check. Recheck immediately before publishing output.
            temporary = None
            try:
                with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", delete=False,
                                                 dir=Path(a.json_out).parent) as stream:
                    temporary = Path(stream.name)
                    json.dump(out, stream, ensure_ascii=False, indent=2)
                reject_output_collision(Path(a.json_out), protected)
                os.replace(temporary, a.json_out)
            except (OSError, ValueError) as error:
                primary["error"] = str(error)
                out["status"] = primary["status"] = "ERROR"
                code = 1
            finally:
                if temporary is not None:
                    temporary.unlink(missing_ok=True)
        print(json.dumps(out, ensure_ascii=False))
        return code

    try:
        snapshots[config_path] = config_snapshot if config_snapshot is not None else file_snapshot(config_path)
        script = config.get("crossref_brain_search")
        if not isinstance(script, str) or not script.strip():
            raise ValueError("crossref_brain_search is required for brain_search")
        script = Path(script)
        if not script.is_absolute():
            script = Path(a.project_dir) / script
        configured_script = script
        script = script.resolve()
        db, bundle = script.parent / "_cache/brain_search.db", script.parent / "_corpus_bundle.md"
        protected.extend([configured_script, script, script.with_name("_reindex.py"), db, bundle])
        if a.json_out:
            reject_output_collision(Path(a.json_out), protected)
        for path in protected[1:]:
            snapshots[path] = file_snapshot(path)
        if not script.is_file():
            raise ValueError(f"brain_search helper missing: {script}")
        reader = brain_reader(script, snapshots[script][0].decode("utf-8"),
                              snapshots[script.with_name("_reindex.py")][0].decode("utf-8"))
        db, bundle = reader["DB"], reader["BUNDLE"]
        primary.update(script=str(script), db=str(db), bundle=str(bundle))
        if not db.is_file():
            return finish("NO_KB", 5)
        with contextlib.closing(readonly_connection(db)) as con:
            for table, columns in (("chunks", ["title", "body", "layer", "path"]),
                                   ("meta", ["k", "v"])):
                if [r[1] for r in con.execute(f"PRAGMA table_info({table})")] != columns:
                    raise ValueError(f"brain_search schema contract: {table}")
            if con.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("brain_search SQLite integrity check failed")
            meta = dict(con.execute("SELECT k,v FROM meta"))
            total = con.execute("SELECT count(*) FROM chunks").fetchone()[0]
            if int(meta["chunks"]) != total or int(meta["files"]) <= 0:
                raise ValueError("brain_search metadata/count mismatch")
            datetime.datetime.strptime(meta["built"], "%Y-%m-%d %H:%M")
            actual = con.execute("SELECT title,body,layer,path FROM chunks "
                                 "WHERE layer=? OR layer LIKE ?", ("D/MYGAME", "D/MYGAME/%")).fetchall()
        primary.update(meta=meta, total_chunks=total, chunk_count=len(actual), integrity="ok")
        if not actual:
            return finish("MISSING", 3)
        probe_meta, hits = reader["query_rows"]("tcgateunmatchedprobe", layer="D/MYGAME", limit=1, db=db)
        if probe_meta != meta or not isinstance(hits, list):
            raise ValueError("brain_search query_rows contract mismatch")
        primary["query_probe"] = {"status": "OK", "hits": len(hits), "mode": "readonly lexical"}
        expected = []
        # Match the canonical build's read_text universal-newline behavior.
        text = snapshots[bundle][0].decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
        files = reader["files_from_bundle"](text)
        if int(meta["files"]) != len(files):
            raise ValueError("brain_search metadata files/full-bundle count mismatch")
        for layer, path, body in files:
            if layer != "D/MYGAME" and not layer.startswith("D/MYGAME/"):
                continue
            for heading, text in reader["sections"](body):
                title = f"[{layer}] {path}" + (f" > {heading}" if heading else "")
                expected.extend((title, piece, layer, path) for piece in reader["pieces"](text))
        if not expected:
            raise ValueError("canonical full bundle has no D/MYGAME chunks")
        digest = lambda rows: hashlib.sha256(json.dumps(sorted(rows), ensure_ascii=False,
                                                        separators=(",", ":")).encode()).hexdigest()
        primary.update(canonical_files=len(files), expected_chunks=len(expected),
                       expected_sha256=digest(expected), actual_sha256=digest(actual),
                       content_match=sorted(expected) == sorted(actual),
                       bundle_mtime=bundle.stat().st_mtime, db_mtime=db.stat().st_mtime)
        return finish("OK", 0) if primary["content_match"] else finish("STALE", 4)
    except Exception as error:  # noqa: BLE001
        primary["error"] = str(error)
        return finish("ERROR", 1)
    finally:
        if reader is not None:
            for con in reader["_connections"]:
                con.close()


def kb_hash(project_dir: str) -> str:
    """선택한 context-mode 런타임과 동일 산식. 다른 홈/legacy DB로 대체하지 않는다."""
    norm = project_dir.replace("\\", "/")
    if is_codex():
        # 네이티브 Codex context-mode의 normalizeWorktreePath/hashProjectDirCanonical.
        if norm and not norm.strip("/"):
            norm = "/"
        elif len(norm) > 2 and norm[1] == ":" and not norm[2:].strip("/"):
            norm = norm[:2] + "/"
        else:
            norm = norm.rstrip("/")
        if sys.platform in ("win32", "darwin"):
            norm = norm.lower()
    return hashlib.sha256(norm.encode()).hexdigest()[:16]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--project-dir", required=True)
    ap.add_argument("--source", required=True)
    ap.add_argument("--bundle", default="")
    ap.add_argument("--json", dest="json_out", default="")
    a = ap.parse_args()

    config_error = ""
    try:
        config_path = Path(a.project_dir) / "team/tc_config.json"
        config_snapshot = file_snapshot(config_path) if config_path.exists() else None
        config = json.loads(config_snapshot[0].decode("utf-8")) if config_snapshot is not None else {}
        if not isinstance(config, dict):
            raise ValueError("tc_config.json must contain an object")
    except (OSError, ValueError) as error:
        config, config_error = {}, str(error)
    if config.get("crossref_engine") == "brain_search":
        return primary_gate(a, config, config_snapshot)

    h = kb_hash(a.project_dir)
    db = os.path.join(context_mode_home(), "context-mode", "content", f"{h}.db")
    out = {
        "project_dir": a.project_dir,
        "kb_hash": h,
        "kb_path": db,
        "source": a.source,
        "status": None,
        "source_id": None,
        "chunk_count": 0,
        "indexed_at": None,
        "bundle": a.bundle,
        "bundle_mtime": None,
    }
    if config_error:
        out["config_error"] = config_error

    def finish(status, code):
        out["status"] = status
        if a.json_out:
            with open(a.json_out, "w", encoding="utf-8") as f:
                json.dump(out, f, ensure_ascii=False, indent=2)
        print(json.dumps(out, ensure_ascii=False))
        return code

    if not os.path.exists(db):
        return finish("NO_KB", 5)

    try:
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        # source 는 부분일치로 찾는다 — ctx_search 의 source 필터와 같은 관용
        row = con.execute(
            "SELECT id, chunk_count, indexed_at FROM sources "
            "WHERE label = ? OR label LIKE ? ORDER BY chunk_count DESC LIMIT 1",
            (a.source, f"%{a.source}%"),
        ).fetchone()
        con.close()
    except Exception as e:  # noqa: BLE001
        print(json.dumps({**out, "status": "ERROR", "error": str(e)}, ensure_ascii=False))
        return 1

    if not row:
        return finish("MISSING", 3)

    out["source_id"], out["chunk_count"], out["indexed_at"] = row

    if a.bundle and os.path.exists(a.bundle):
        bm = datetime.datetime.fromtimestamp(os.path.getmtime(a.bundle))
        out["bundle_mtime"] = bm.strftime("%Y-%m-%d %H:%M:%S")
        try:
            # context-mode 는 sources.indexed_at 을 UTC 로 적는다. 번들 mtime 은 로컬시라
            # 그대로 비교하면 KST(UTC+9) 만큼 색인이 과거로 보여 재색인 직후에도 STALE 이
            # 된다 — 즉 번들을 9시간 안에 재생성하면 대조가 영구히 꺼진다(2026-08-25 실측:
            # 재색인 성공 직후 indexed_at=08-24 16:07 vs bundle_mtime=08-25 00:53 → STALE).
            # 비교는 UTC 로 맞추고, 출력용 bundle_mtime 은 사람이 읽는 로컬시로 유지한다.
            bm_utc = datetime.datetime.utcfromtimestamp(os.path.getmtime(a.bundle))
            idx = datetime.datetime.strptime(str(row[2])[:19], "%Y-%m-%d %H:%M:%S")
            if bm_utc > idx:
                return finish("STALE", 4)
        except ValueError:
            pass  # 시각 파싱 실패는 신선도 판정 포기(비차단)

    return finish("OK", 0)


if __name__ == "__main__":
    sys.exit(main())
