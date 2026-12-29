# Changelog

All notable changes to this project are documented here.

---

## [Unreleased]

---

## [4.5.0] - 2026-12-29

- Add local tc-ai environment discovery, integer and state checks, and optional CBMC and TLC runs.
- Keep reproduction candidates separate from live results. Link only unchanged cases on the same build.

## [4.4.1] - 2026-12-28

- Document per-game connections and Codex setup.

## [4.4.0] - 2026-12-28

- Use tc-team for local S5 authoring or Sheet publishing and tc-ai for execution on the same cases.
- Import Sheet snapshots, record evidence by build, preview eligible targets, connect project adapters and review local issue drafts.
- Install both skills by default. The original Markdown exporter remains a legacy CLI. Existing user data is retained.
- Check CommonJS and ES module references during publication.

---

## [v4.3.15] — 2026-12-03

### Changed
- **"Planner check" is now "work check".** Open questions are no longer only for planners: server and client teams answer in the same place. The question panel header is `업무 확인 요청` and the answer column header is `업무 확인사항` (was `기획 확인 요청` / `기획 답변`). The note value `기획 확인 필요` becomes `업무 확인사항`, the `_labels.json` key `기획확인` becomes `업무확인`, and the design tag `[J:기획확인]` becomes `[J:업무 확인사항]`. Everything that reads these still accepts the old names, so existing tabs and spec folders keep working. Existing sheets are not rewritten.
- **Server and client questions go to the TC note column, not the panel.** The note column (K) accepts `서버팀 문의 필요` and `클라팀 문의 필요` (or both). The pipeline no longer generates test-data requests in the panel.
- **Combat basic-function rows drop art and presentation.** For sentinels, characters, skills, bosses and other combat features, the basic-function table keeps trigger condition, cooldown, target, effect, range and chaining only. Animation, effects, sound, models, icons and resource names stay out (`tc-설계.md`). Design review flags such rows as C-04d [HIGH].
- **Crossref looks further before giving up on a question.** Pages from the same content family (same folder prefix) and shared rules such as reconnect windows or session leave count as the same system. A question that an answer only partly covers is narrowed to the covered case instead of staying open. A new last gate ③ searches other features' raw spec text (`team/specs/*/confluence_raw.md`) before an item is kept as a question. When a content spec and a shared rule disagree (for example a battleground reconnect window vs. the general "resume at saved position" login rule), the content spec wins.
- **Labeling rules:** don't ask about what basic character movement (walk, jump, ledge grab) already covers. Look up login and reconnect behaviour in the login spec first.
- **Ask only what has to be asked.** If the extracted game data has a value, use it as the expected result and cite the key, even when the spec text says something else or marks it "to be confirmed after balancing". A spec-vs-data mismatch is a doc fix request, not a question, so it stays out of the panel. Crossref now applies the data value (`apply`) instead of keeping such items. Questions about state recovery after a disconnect mid-action go to the note as `서버팀 문의 필요`; display time, toast or help text and highlight style go as `클라팀 문의 필요`. In the first real run these rules would have cut the panel from 20 questions to 9.
- Codex engine: the Opus-tier and review roles use `gpt-6.2-sol`.
- The final report also lists items the reviewer left as "needs a way to reproduce", mapped to final TC numbers when the row map is trustworthy.
- `crossref_source_gate.py` now reads the brain index read-only, rejects a file that changes while it is being read, and refuses to write over one of its inputs.

### Fixed
- **The note column now follows the question panel.** Before, dropping a question from the panel left its TCs marked `업무 확인사항`. In one real run the panel had 1 question while 10 TCs still said `업무 확인사항` and none said server or client. FINAL-5a now decides each flagged TC's note too: it keeps the panel link, or changes to `서버팀 문의 필요` / `클라팀 문의 필요`, or clears the note with a one-line reason (new `lib/note_reclass.js`). After the panel is written, only cells that still say `업무 확인사항` are changed, so manual edits stay. TCs waiting for a planner answer must keep a panel question. Missing decisions get one correction round, then show up in the final report. In the same real run, re-running this step changed 10 cells: 4 to server, 6 cleared. A clear-with-reason note written as `답 있음: <source>` (the wording used for dropped questions) is accepted the same as `없음: <reason>`.

### Tests
- New `term_unify.test.js` (old and new names are read the same way across the chain), `crossref_primary_gate.test.py` and `note_reclass.test.js` (including a positive sample where nothing is decided, and the wiring order in `finalize.sh`).
- Fresh tree with `npm install`: see release notes for the gate run.

### Not yet verified in a real run
- The gate ③ result line (`기획서원문 관문: …`) was not written in the first real run, although the search itself ran.
- The combat art rule has not met a combat spec in a real run yet.

---

## [v4.3.14] — 2026-11-13

### Added
- **Planner answers now build up in the analysis doc.** `tc-team/lib/answers_merge.js` appends each batch of planner answers to the latest-version `analysis.md` of that feature (Part D), so the newest version is always the most complete one. `answers_weave.js` applies LLM-proposed edits that fold those answers into the body (boundary values, open-item lists, key lists). It only applies the edits and makes no decisions of its own.
- **`waiting_tcs.js`** lists TCs that are waiting on a planner answer, and flags a waiting TC whose question never reached the planner. Before this, a TC could keep "needs planner check" in its note after its question had been filtered out.
- **`id_space.js`** re-maps `coverage.json` TC ids to the final TC numbers after S5 inserts or removes rows and regroup renumbers column A. Before this, coverage links could point at a different TC while every existence check still passed.

### Changed
- Rule files (`tc-분석`, `tc-설계`, `tc-대조`, `tc-리뷰`, `라벨링_기준`, `완료처리`) and the S1/full chain scripts are updated for the answer flow above. The duplicate gate, quality report, xlsx extraction and confidence scoring got fixes and more tests.
- A company-only step that reassigns the QA ticket on the first TC run is skipped in the public build.

### Tests
- Fresh clone with `npm install`: all `tc-team` and `tc-team-ai` suites green, including a run with a clean Python (`PYTHONNOUSERSITE=1`).

---

## [v4.3.13] — 2026-11-09

### Fixed
- **`appscript/dashboard_share.gs` shipped a real Slack channel ID and channel name.** `SLACK_CHANNEL` is now `YOUR_SLACK_CHANNEL_ID`. Set it to your own channel before deploying the Apps Script, or the share checkbox has nowhere to post.
- **The bug-key check in column J now expects `BUG-<number>`.** It used the original project's issue key. If your tracker uses another key, change `J_BUG_RE` in `scripts/util/validate_tc_rows.js` and the matching rule lines. Example keys elsewhere are now `PROJ-1234`.
- `dashboard_share.gs`: the web-report link now points at `https://YOUR_REPORT_SITE/` (it pointed at the original project's report site).
- Build and command names from the original project, real page IDs and a page title in a test fixture, and a few real UI string keys and in-game messages in rule examples are replaced with neutral ones. These were a trunk branch name, a milestone build label, a cheat-command prefix and a dashboard title. No behaviour change: test results match v4.3.12.

---

## [v4.3.12] — 2026-11-09

### Fixed
- **v4.3.11 missed the files with Korean names.** The replacement listed files with `git ls-files`, which escapes non-ASCII paths, so the rule files (`skills/tc-team/rules/*.md`, including the learning ledgers) were never opened. The check that followed used the same list and reported nothing left. This release applies the same replacement to those files, plus the remaining feature names, class-skill spec titles and boss names found there (`기능AJ` … `기능BI`, `샘플보스B`/`샘플보스C`, `샘플몬스터`). The check now walks the folder directly.
- No behaviour change: test results match v4.3.10.

---

## [v4.3.11] — 2026-11-09

### Changed
- **Real feature names from the project the rules were tuned on are replaced with neutral labels.** Learning ledgers, rule examples, comments and test fixtures named specific spec pages (feature folders such as an auto-hunt feature or a boss encounter). These are now `기능H` … `기능AI`, continuing the `기능A`–`기능G` labels used in earlier releases. A `_vN` version suffix is kept, so "same feature, later run" still reads correctly. Generic game words (inventory, mail, chat, PK, and so on) are left as they are.
- No behaviour change: names are replaced consistently in code, rules and tests, and test results match v4.3.10.

---

## [v4.3.10] — 2026-11-09

### Changed
- **The project name the rules were validated on is gone from the public repo.** It is now the placeholder `MYGAME` / `mygame` everywhere. Rule text, agent prompts, comments and tests change together, so behaviour inside the repo is unchanged (test suites give the same results as v4.3.9).
- **⚠ Two runtime names changed — check this if you already set `crossref_brain: "on"`.**
  - The crossref output file is now `brain_crossref.json`. Crossref files written by v4.3.9 or earlier are ignored. Rerun S1 to regenerate.
  - Evidence headers are now `[D/MYGAME]`. Set `"domain": "MYGAME"` in `brain_manifest.json` and rebuild the bundle, or rename `MYGAME` to your project name in `skills/tc-team/rules/tc-대조.md`.

---

## [v4.3.9] — 2026-11-08

### Added

- **Second-brain kit (`brain/`).** `build_bundle.py` gathers your own docs into one layered bundle (`# [layer/domain] path` per document); versioned spec folders keep only the latest version, and archive copies are excluded by `deny` globs. `brain_search.py` searches the bundle from any folder with SQLite FTS5 (standard library only). `brain_manifest.example.json` is the template; the real manifest is git-ignored.
- **`crossref_bundle` in `team/tc_config.json.example`.** When it points at the bundle, the S1 chain re-indexes it into context-mode on its own if the index is missing or older than the file (the gate and indexer already shipped in v4.2.3).

### Changed

- **The knowledge index is now recommended, not just optional.** README, PREREQUISITES and `brain/README.md` say plainly that tc-team runs fully only with a second brain, and point to the author's setup walkthrough on AI TRY. `crossref_brain` is still `off` by default, so a fresh clone behaves exactly as before.

## [v4.3.8] — 2026-10-26

### Added

- **Quality report.** After the TCs are confirmed, the chain derives `quality_report.md/html/json` deterministically and ships the MD at FINAL-3. It shows the feature tree, source-to-TC coverage with the denominators kept apart, excluded / uncovered items, review notes and questions, and the execution plan. It never changes the existing result or execution columns, and it is also produced on `--no-sheet` and S6/S7 resumes.
- **Execution-plan metadata in the S1 design.** Each design now records ten execution checks (auth failures, rejoin, reconnect, retention, URL/state tampering, token tampering, duplicate submit / concurrency, address change, viewport, calendar). Analysis §3.12 and design-review criterion C-17 cover the four policies and six extra viewpoints. Older designs without the metadata are reported as unknown, not as passing.
- **Design evidence audit** (`lib/design_evidence_audit.js`). A read-only comparison of the settings a design declares against the declared baseline; the HIGH count is written to the chain log. Judging meaning, source and approval stays with review criteria C-06 / C-16.
- **Cheat memo (FINAL-5).** The model only names registered cheat ids and item-name search terms; `lib/cheat_memo.js` resolves the real item id, assembles the command and writes it as a cell note on the top row of each sub-category. A name that matches up to three items gets one line per item; a name that matches more is treated as too broad and dropped. Cell values are never changed. Non-blocking; turn off with `TCTEAM_CHEAT_MEMO=0`.
- **Resource-failure stop.** Quota and model-capacity failures now return retry code `11` and the S1 chain stops with exit `15` (`[STOP:resource]`) instead of retrying into the same wall. `test/pipeline_retry.test.js` pins it.

### Changed

- **Planning-confirmation panel layout for new tabs.** Sections now start at `R2`: a header row per section, then `R` = item number (restarting at 1 in each section) and `S` = item text. The old `M`/`N` block from row 12 is no longer written; existing tabs are not migrated. `test/sheet_layout_contract.test.js` keeps the label block one column clear of the project-info panel.
- **Codex runner.** The first turn now waits for the tool catalog (the app CLI could start before its servers were up and skip tools), the CLI is resolved as `CODEX_CMD` → newest app CLI → `PATH`, the run is logged with the model actually called, and the sandbox setting matches the Claude workers.
- **Brain index runtime.** The gate, the indexer and the search child now read the same runtime home, including `CODEX_HOME` under Codex, so they cannot look at different knowledge bases (`test/brain_runtime_paths.test.py`).
- **Rules.** `tc-분석` · `tc-설계` · `tc-설계검수` · `tc-생성` · `tc-리뷰` · `라벨링_기준` · `완료처리` and `SKILL.md` follow the changes above.

---

## [v4.3.7] — 2026-10-12

### Fixed

- **The AI edition's preservation gate missed the short Korean negative.** It scored a sentence as negative only when the word before 「확인」 starts with 않·없·못·아니 (「~않는지 확인」). The short form 「안 ~는지 확인」 ends in a positive-looking verb — 「안 되는지」 ends in 「되는지」 — so it was scored positive, and a split that dropped the 「안」 passed. A standalone 「안」 right before that verb now makes the sentence negative. 안 inside a word (안내 · 안전 · 안쪽 · 동안) does not.
- **「동안」 counted as a kept negation.** For a negative original, the gate took any 「안 」 in the expectation as proof that the negation survived — including the last syllable of 동안 · 제안 · 보안, so 「30일 동안 삭제된다」 passed for 「30일 동안 삭제되지 않는지」. Only a standalone 「안」 counts now. In an internal set of 13,366 final TCs, 43 of the 2,738 negative sentences had this shape.
- **The rewrite rule contradicted the gate.** Rule 5 said a sentence ending in 「~되는지 확인」 is positive, which is exactly how 「안 되는지 확인」 ends. The rule and the retry note sent after `polarity_lost` now name the short form.
- Measured before release: the short form itself occurs 0 times in that set, so no sentence changed polarity. Re-gating the one real AI run (106 accepted splits, 114 attempt outputs) changed no verdict. Each hole is pinned by a sample that fails for that reason alone, and five deliberately broken versions of the fix each turn a test red.

---

## [v4.3.6] — 2026-10-09

### Added

- **An AI edition — `tc-team-ai`.** Give it a spec (a Confluence link or a file) and no spreadsheet. It runs the same engine up to S5, then writes a Markdown bundle that an AI agent can run QA from: `INDEX.md` (execution rules, run order, open planning questions), `cases/NN_<group>.md`, `spec.md` and `results.md`.
  - Every TC keeps its reproduction sentence byte for byte, and that sentence stays the source of truth. Beside it, a model splits the sentence into precondition, action, expectation and observation.
  - A deterministic gate checks each split against the original sentence: numbers, English identifiers, quoted UI strings, negation, and how many of the original's content words survive. A split that fails twice is dropped, and that TC ships as the original sentence only.
  - Each split is stored with the sentence it was made from. If the final TC list is rebuilt and a sentence changes, the export throws the old split away instead of attaching it to the wrong TC.
  - Confidence grades are computed without a sheet, by the same `confidence_core.js`.
  - Each TC lists up to three spec rules that cover it. A rule is joined to the final TC by its sentence, not its row number, because the coverage ledger is numbered before S5 inserts, deletes and renumbers rows. The same sentence may sit in a `기본기능` (smoke) row and a QA row, which the design allows; then the section of the ledger's row decides. A link that still cannot be joined is left out rather than attached to the wrong TC, and `AI_DONE` counts these as `rule_links_unmapped` (`null` when the run has no ledger to join).
  - Runner: `node tc-team-ai/scripts/run_ai.js --feature _ai_<name>`. Skill: `/tc-team-ai`. Run folders must start with `_ai_`, so an AI run never shares a spec folder or a `state.json` entry with a sheet run of the same spec, and may use only letters, digits, `_` and `-`, because the chain puts the name into shell commands. A run in which not one rewrite output could be read stops with exit 12 instead of shipping an all-original bundle: either nothing was written (CLI missing, wrong model name, no network) or nothing was valid JSON.
- **`run_pipeline_full.sh --no-sheet`.** The chain stops after S5 with the final TC JSON. S1 gets `--local`: it skips the Slack kick-off, and its designer is told to skip the Drive upload. S6 and S7 never run. `tc-team-ai/test/engine_nosheet.test.js` pins this with a `--sheet-id` control run.
- **Install modes.** `setup.ps1 -Mode human|ai|both`, `setup.sh --mode …`, or `TC_MODE`; `install.ps1` asks, and installs the human edition when it cannot ask (a non-interactive host). `human` is the default and installs exactly what it did before. `ai` installs the AI skill, the three S1 agents and the tc-team rule folder, and skips the Google setup.
- **Spec fetch without a model.** `tc-team/lib/confluence_fetch.py` uses the Confluence REST API to write `confluence_raw.md`, plus the storage HTML, source metadata and up to five linked pages. BeautifulSoup and markdownify are vendored under `tc-team/lib/_vendor` together with their dependencies (soupsieve, six, typing_extensions) and licences, so nothing needs `pip install`. `tc-team/scripts/s0_prepare.py` does all of S0 for a sheet run, and `tc-team/lib/list_tabs.js` lists a spreadsheet's tabs for the `_vN` decision.
- **Codex engine.** `TCTEAM_ENGINE=codex` sends every model stage through `codex exec` (`scripts/util/run-agent-codex.sh` → `run_agent_codex.py`). It takes the same arguments as `run-agent.sh`, and Claude stays the default.

### Changed

- **S7 looks for the answer before it asks.** FINAL-5a used to turn every design-time open point into a planning-confirmation question. It now searches other sections of the spec, linked pages and extracted game-data descriptions first, then drops a candidate that is already answered, that a TC can be written without, or that repeats another question's axis. Dropped candidates go to `_labels_dropped.json` and appear in the completion report, so nothing disappears silently.
- **Confidence no longer reads S7's delta cross-reference items** (`excludeS7Delta`, on by default). S7 merges them after FINAL-0 has scored, so a normal run never saw them; a later FINAL-0 re-run did, and pushed grades down to D. Both runs now score the same input.
- **Column J takes status flags only.** S4's edits and added rows may write empty, `추후 구현`, `구현 우선순위 낮음`, `기획 확인 필요` or `BUG-N` in column J, and the fix-plan validator rejects anything else.

### Fixed

- `install.ps1` advertised a `/tc-로컬` command that has not existed since v4.0.0. It now prints the usage for the mode you installed.

---

## [v4.3.5] — 2026-09-28

### Fixed

- **The published sheet writer could not load.** `apply_format_tab.js` requires `./tc_utilities` at the top of the file, and that module had not been shipped since v4.3.3 — on a fresh clone S6 died while loading its modules. It ships now, together with two modules reached only through lazily-evaluated `require`s (`create_xlsx_tc_from_json.js`, `load_snapshot.js`). The dependency checker never saw this because it matched paths *with an extension*; it now resolves extension-less relative `require('./x')` too, and was checked against a positive sample (remove the module → it fails for exactly that reason).
- **`xlsx` was used but never declared.** Two modules and a rule example load it; it is now in `package.json`.
- **Resuming a run silently threw away the review's fixes.** Resume at S4 or S5 and the previous attempt's apply ledger was still in place, so the same patches were skipped as "already applied" — the review's corrections and the stitched rows never reached the sheet, and the run exited 0 with only the `skipped` count as a clue. S5 now clears its ledgers and restores the coverage ledger from S4's copy on entry, and stops (exit 14) if it cannot.
- **Tables were only partly in the coverage ledger.** The slicer cut tables cell by cell and dropped short cells, so about a fifth of table data rows (295 of 1,473 across 39 runs) never became rules — while traceability still reported 100%. Table rows now also become row-level rules (`table-row`) that carry their header context. Rows with no rule: 604 → 355; rules: 5,868 → 6,090.
- **A review edit could break a row that S3 had already passed.** If a stage-4 edit would introduce a blocking pre-write violation, S5 now refuses that one edit (the original text stays), keeps going, and lists the refusal in the completion report — instead of letting the run die at S6.
- **The S1 cross-check was handed less than its rule says.** The hand-off listed only two sections of the analysis, so "needs confirmation" items born in the design never went through the main cross-check. It now receives the full set the rule defines.
- `sheet_write.js` passes through *why* a pre-write check blocked, instead of only an exit code.

### Changed

- **S1's designer runs on Claude Opus 5.5 (effort max).** Only the designer and the gap-repair step use it; inspection and cross-reference stay on Sonnet. One environment variable rolls a run back (`TCTEAM_OPUS_MODEL`).
- **Model calls are isolated.** The chain scripts export `TCTEAM_ISOLATE=1`: each `claude -p` child starts without the operator's settings, plugins, MCP connectors, global rules or auto-memory, and the tools in its agent file become its tool list (`scripts/util/runagent_isolate.js`). Before this, every child carried the operator's whole environment — including summaries of unrelated sessions — into its first turn. `TCTEAM_ISOLATE=0` opts a run out.
- **The docs caught up with the single-call chain.** README and PREREQUISITES §5 still described a semi-automatic runbook that needed the Workflow tool for S3·S4. The standard path has been `tc-team/scripts/run_pipeline_full.sh` (model stages as `claude -p` calls) for some time; the Workflow tool is only for the manual fallback.
- **Dependency checker:** paths a test builds inside its own sandbox (`C:/x/…`, `${spec}/…`) are no longer reported as missing — relative fixture paths still are. CHANGELOG is exempt from the agent-name check as it already was from the path check.

### Not shipped

- The regression test for the resume fix is built on an internal spec and stays out of the public tree. The fix itself ships.

---

## [v4.3.4] — 2026-09-18

### Fixed

- **The panel and the label block were a generation apart, and the label won.** The project-info panel and the label block are interlocked one column apart — old layout K~O with labels at L, current layout L~P with labels at M. v4.3.3 moved the panel to the current layout and left the label writer where it was, putting both at L: the labels were written straight over the panel's own title cells. The two move together, along with the assignee filler, and the layout gate now asserts the one-column relationship in both directions. Verified against a positive sample first — on the previous release it fails.
- **A usage example still named an agent retired two majors ago.** `pipeline_retry.sh` documented its wrapper with `--agent tc-writer-v2`, a name that stopped existing in v4.0.0. Anyone copying that line got an agent the repository does not ship. It now names a current one, and the dependency checker — which reads `--agent` flags as hard requirements — confirms it resolves.

### Changed

- **The remaining shared utilities came forward.** The published copies had been frozen since 2026-09-04 because this directory was never part of the sync path: the retry wrapper (token-expiry now aborts immediately instead of burning retries), the SSoT drift check (its scan now covers the finalize and pipeline entry scripts), and the label writer. They are declared file by file rather than as a directory — several files in here are deliberately *older* than their source, having been hand-sanitized for publication, and a blanket sync would undo that.
- **`bvt_slack.gs` is retired; `dashboard_share.gs` replaces it.** The deploy script does a full replace of the Apps Script project, so its list and the shipped `appscript/` directory have to agree exactly — a file left behind in one and dropped from the other silently deletes functions from the deployed project. Both now match the deploy script, and the sync declares that list explicitly instead of leaving the directory to drift.

---

## [v4.3.3] — 2026-09-18

### Fixed

- **The sheet writer and the sheet validator were a generation apart.** v4.3.2 shipped a validator that expects the twelve-column layout — the link column was added at J, pushing the memo to K and the assignee to L — while the writer in the same tree still emitted eleven columns. Input that arrives with its headers is matched by name and adapts on its own, so this stayed invisible there; a headerless sheet dump is read **by position**, and the validator read column index 10. On an eleven-column sheet that index is the assignee, not the memo. Every value downstream of it was one cell off, and nothing complained. The four files that define this layout — the writer, the formatter, the project-info panel, and the assignee filler — are now on the same generation and are declared as a set that moves together.

### Added

- **A contract gate between the two sides of the sheet layout.** The existing suites test the writer and the validator each on their own, which is exactly why a mismatch *between* them survived: both halves were green. The new gate reads the writer's header array and the validator's positional index out of the sources and asserts they agree on where the memo column is. Confirmed against a positive sample before it was trusted — run against the previous release it fails with `9 !== 10`, which is the defect it exists to catch.

---

## [v4.3.2] — 2026-09-18

### Added

- **The crossref step was allowed to read the data tables, and never did.** A rule change on 2026-09-10 unlocked value lookups against the local spreadsheet tables, but measurement on the next live run showed the agent had not opened a single one — it kept answering from the wiki index alone. `lib/xlsx_extract.js` now does the reading deterministically: it parses the table index, detects which sheets a spec actually names, keeps only the rows whose tokens the spec mentions (whole files were dragging in tens of kilobytes of unrelated rows), and renders a bounded extract that carries its own provenance line — file, sheet, row count, build, date. A question answered from a table now says which cell it came from.
- **A design's image markers were never checked against the spec they claim to describe.** Across every spec on disk (94 specs, 11,644 test cases), the R2 confidence signal correlated with the number of markers the designer wrote (r = 0.845) and almost not at all with the number of images the spec actually contains (r = 0.197). The same Confluence page, run twice, produced 0 images / 17 markers / R2 at 80% and 37 images / 0 markers / R2 at 0%. R2 was not a broken formula; it was reading a broken input. `lib/design_image_marker_audit.js` now audits the markers against the spec itself, and R2 is demoted to a badge — it carries no score.
- **The learning DB is now three tiers.** Patterns confirmed into the rules stay in `tc-학습.md`; a single sighting goes to an observation buffer and is promoted only on a second occurrence; entries already folded into a rule file move to a history archive. The pipeline loads only the first tier.
- Test suites for the delta crossref, impact scope, S1 crossref working directory, S1 designer output ceiling, and the table extractor.

### Changed

- **The last delta crossref was injecting into a file that did not exist yet.** The S7 pass ran *before* `finalize`, but the planning-question panel it injects into (`_labels.json`) is written *by* finalize's own FINAL-5a step — so every run injected into nothing and reported zero. It now runs between FINAL-5a and FINAL-5b, after the panel is derived and before it is written. The function itself moved out of `run_pipeline_full.sh` into `scripts/crossref_delta.sh`, so both call sites (S4 and S7) share one definition instead of two copies that drift.
- **Confidence now cites the spec instead of guessing at it.** When the content words of a test sentence appear in a single cell of the source spec above a 0.7 threshold, R2 and R3 drop to advisory and the memo quotes the source line. Sentence-shaped unresolved items are also attached only to their own test case now — previously a whole sentence went into the matcher, common words matched nearly every case on the screen, and one run averaged 8.8 unresolved items per test with 99% landing in the lowest band. Saturated signal is no signal.

### Fixed

- **An empty verification-stage cell reached the sheet.** The tree items were guarded by an enum check, but the basic-function table's own cells were not, so a blank stage passed through conversion into the skeleton and out to the spreadsheet — the column is hidden in the sheet view, so nobody saw it being left empty. It is now caught before sentence generation (exit 4). The published copy of `validate_tc_rows.js` had been frozen since 2026-09-04 and was missing both this check and the BTS column shift; it is now synchronized.
- **The dependency checker flagged its own examples and regex literals.** A path written inside a regex literal (`$TCTEAM\/scripts\/x\.sh`) was read as a literal path and reported missing, and the checker's own explanatory comment was reported against itself. Both are exempt now, verified by removing a real file and confirming the failure still reproduces.

---

## [v4.3.1] — 2026-09-09

### Fixed

- **Confidence penalties were landing on the wrong screen.** The R5 coverage penalty joins `coverage_gaps` entries — keyed by an English subcategory key — to the Korean leaves of the design tree, and it did so **by array position**, on the assumption that design preserves the order analysis emitted. Design does not: it merges and reorders subcategories freely (one equipment spec went from 19 analysis keys to 10 design leaves). Measured across every spec on disk, of 166 subcategories carrying gaps, **76 were attached to a different subcategory than the one that had the hole** — typically shifted by one, so the penalty fell on an adjacent screen while the screen that was actually uncovered kept a perfect score. The join is now by declared name from `candidates.json` using exact token matching (partial matching is refused, so `진입` cannot capture `진입점`), falling back to a majority vote over the line each gap's own `nearest_design` points at, and attaching nothing at all when neither resolves. Guessing by position is worse than letting R5 sit idle.

### Changed

- **Questions reached the planner without ever having been asked of the wiki.** The MYGAME crossref step runs once, between S1 and S2, so it can only see the confirmation items that exist at that moment. The adversarial review at S4 creates more of them, and those reached a human unqueried — the single largest source of questions whose answers were already written down somewhere. Two delta passes now close it: one at S4→S5, the only point where an answer can still flow through the apply path into a test's expected value, and one at S6→S7, the last net before the request panel is written. The crossref input also widened from the unspecified-value checklist and the external-dependency table to the **entire** confirmation block, which had quietly been carrying analyst ambiguity notes and missing-interaction items that no lens ever queried. Each question now leaves with one of three verdicts attached — defined, located, or **no basis found**. The third is the point: it is what distinguishes a question that was researched from one that was merely asked.

- **Rapid-click cases were being generated for buttons that grant nothing.** The repetition lens produced a "click twice within 500ms" candidate for every subcategory that accepts input, a worked example in the design rules demonstrated it on a button whose only effect is opening a window, and the design review gate then required the pattern at 100%. Three layers reinforcing a case that verifies nothing: a window cannot be opened twice in a way anyone can observe. The pattern is now scoped to buttons where a single click actually grants a reward. Duplicate resource spend — the real risk on purchase and upgrade buttons — stays on the concurrency axis, which already owned it.


- **The README never said where the test design comes from.** Stages S1–S3 follow the ISTQB test development process — test analysis, test design, test implementation — and cases are derived with equivalence partitioning, boundary values and state transition, which the design rules in `rules/` have required all along. None of it was stated anywhere in the repository, so a reader had no way to tell a standards-based design from whatever a model happened to produce. The grounding is now the second line of the README, above the scope statement.

- **The Korean write-up was reachable only as a parenthetical.** The page exists and covers the same material, but the badge row named no language at all, and both prose references filed Korean as an aside — `([한국어])`. Korean now sits beside English as an equal option in all three places: a badge of its own, the setup callout, and the stage-table footer. Badge labels stay in ASCII deliberately: shields.io measures label text with Verdana metrics, so the same badge that renders 230px wide in English collapses to 61px in Hangul and clips. Hangul is used in the prose, where it renders correctly.

- **The repository description still advertised the retired engine.** Three releases after v4.0.0 retired the v2 multi-agent orchestrator, the sidebar was still promising it — alongside a "deterministic engine (tc_v3) preview" that had since shipped as the product. The README's first line and the repository's own summary were saying opposite things to the same reader. The description now states what the pipeline does and what owns the gates. The write-up is linked as the repository homepage, and eleven topics were added.

---

## [v4.3.0] — 2026-09-07

**Given two specification documents, the run covered one of them, passed every gate, and reported success.**

### Fixed

- **A second specification document was filed as a link, not as source.** When the user supplies more than one spec, the second was being written to `linked/` — the folder for documents the body merely references. Two rules then combine badly: the coverage ledger slices `confluence_raw.md` and only that file, and the analysis rules forbid promoting a linked document into scope. So the second document contributed nothing, the ledger never knew it existed, uncovered-item count stayed at zero, and the read-back check passed. Every signal was green. Merging the two into one raw file produced 70 test cases that came from the second document alone. Multiple specs are now merged into a single `confluence_raw.md` with a provenance header naming each source and its precedence; `sheet_info.txt` records the additional URL so later comparisons do not diff against the primary document only. The one-hop prefetch into `linked/` is unchanged — the test is whether the user asked for test cases from that document.

- **Resuming a run silently reverted column F.** The patch ledger is keyed by `['edit', tc_id, column, after]`. A ledger left over from the previous attempt matches everything, so `edit_cell` skips the entire batch — and because resume restarts from the original snapshot, the column reverts to its pre-correction state. Row counts and exit codes both look normal; the only signal is a skip count. `{"ok":true,"applied":3,"skipped":94,"conflicts":0}` is not a success. The ledger is now cleared before a resume, and the pass/fail test is stated in the runbook: applied equals the patch count, skipped is zero.

- **The duplicate gate deleted rows that the quality pass had made identical.** Two rows are not duplicates because they read the same now; they are duplicates if they read the same in the pre-correction snapshot. The quality lens, removing abstract phrasing, was also stripping the interruption-point and prior-state prefix that distinguished exception cases — and merging the result destroyed per-interval recovery coverage (five rows collapsed into two pairs). The gate now compares against the snapshot first: differing originals mean restore the prefix, matching originals mean a genuine design duplicate.

- **Update scoping read a stale local snapshot.** The snapshot is written once, at creation. Judging impact from it against a sheet that has since moved gave 100 rows and 7 groups where the live sheet had 143 and 2, and raised 30 alarms for 19 real changes. Scope and completeness are now decided by re-reading the live sheet.

### Added

- **Impact-scope extraction** (`tc-team/lib/impact_scope.js`). Graph neighbours at one and two hops are promoted into scope only when the concept actually appears in the specification body, filtered by document frequency so that domain-common words do not carry everything through. A human-approved alias table covers the case where the concept is present but the node's title uses a different token; `team/impact_aliases.json.template` documents the format and the criteria for adding an entry. Absent the table the tool runs unchanged, with alias rescue disabled.

- **Cross-reference stub audit and count normalisation** (`crossref_stub_audit.js`, `crossref_counts_normalize.js`), plus `scripts/confidence/sync_jtags.js` for finalisation.

### Changed

- **Adding to an existing tab is now a distinct input branch.** "Add this improvement spec to the existing X test cases" means merging into that tab under its own classification and identifier range — not creating an `_vN` tab beside it. Improvements that contradict existing cases are an update, not an append, and are surfaced before anything is written.

- **Pipeline steps are no longer invoked in the background individually.** The standard is one synchronous process. Dispatching each segment separately buried the completion signal until the next session became active, once for thirteen hours.

- **References to internal operational documents are marked as excluded.** The public distribution does not ship the backlog, the pre-run checklist, or the incident history, and the rules now say so where they used to link to them.

---

## [v4.2.3] — 2026-09-04

**A gate truncated its own report, so every large run failed the same way and no one could see why.**

### Fixed

- **The content gate handed the correction agent only the first 30 violations.** That detail list is the agent's *only* input. Everything past the cap was never shown to it, so it could not be corrected, so the re-check failed and the run stopped on an integrity halt. A run with 49 violations corrected 30 of 30 seen and 0 of 19 unseen — which means any run above the cap failed structurally, not occasionally. The list is now complete by default; a cap is available through `TCTEAM_GATE_DETAIL_MAX` for anyone who wants one, and taking it prints a warning naming how many violations are being dropped.

- **`.env.example` named two Drive folder variables that nothing reads.** The uploader reads a single root folder id and creates per-feature subfolders itself. Someone filling in the documented names got no upload and no error. The example and the setup table now use the variable the code actually reads, and say plainly that leaving it unset keeps output local.

### Added

- **A handoff gate between steps.** Each step consumes the previous step's markdown, and a file that was written but cut short — zero bytes, under size, an odd number of code fences, a table row left open — reads as valid input and produces quiet nonsense downstream. `scripts/handoff_gate.py` checks those deterministically before the next step starts; a missing gate logs a warning rather than silently passing.

- **A source gate for the cross-reference step.** The knowledge base is keyed by project directory. The chain runs its cross-reference agent from one directory while the corpus had only ever been indexed under another, so every query returned no results — and *that* output is indistinguishable from the legitimate path where a query runs and legitimately finds nothing. The gate separates the two: "searched, nothing there" passes, "nowhere to search" reports a distinct exit code. A companion helper indexes the corpus into the directory the chain actually uses, so the split cannot silently reappear.

- **A navigation sidebar for the sheet.** Links in cells need two clicks, and switching sheets from a simple trigger changes server state without moving the user's view. A sidebar click is a user-initiated execution and does move it. The list is read from the dashboard's existing link formulas, so regenerating the dashboard updates the sidebar with no separate mapping to maintain.

### Changed

- **Label finalisation no longer discards work to report a failure.** The agent run is factored so the first pass and the correction round take the same path, and a blocking finding gets one correction round instead of ending the run. If it survives that round the labels are still written and the step reports failure — recording the result and refusing the green light are not the same decision, and conflating them threw away everything for one bad line.

- **The TC authoring, design, review and inspection rules were revised together.** Identifier keys in parentheses are now confined to toast and notice messages; several negative-and-exception constructions were replaced with a single positive rule; one inspection check was retired after measurement showed it introduced defects rather than catching them.

---

## [v4.2.2] — 2026-08-23

**`.gitignore` listed credential files by name, so every new one arrived unprotected.**

### Fixed

- **Config files were ignored individually rather than by shape.** `jira_config.json` and `slack_config.json` each had their own line. A third file of exactly the same kind, added later, matched none of them and was protected only by never having been staged. Replaced with `*_config.json`; the `.template` and `.example` forms do not match the glob, so the bundled samples stay tracked. No currently tracked file changes status.

  This is the same defect as the hardcoded exemption list fixed in v4.2.1, in a different file: enumerating names means the next thing you add is outside the rule.

- **`dep_check.py` did not understand globs in `.gitignore`.** It compared literal names, so the moment the ignore rule got *broader*, the checker got *narrower* and reported two references as missing. It now matches globs too. The same regression check as before — remove a shipped file, confirm it is named and the exit code is non-zero — still passes.

- The Slack setup hint printed a token-shaped example, which the credential scan then had to be told to ignore on every run. It now prints a bracketed placeholder like the rest of the repo.

### Notes

The tooling that found this — a corpus of planted, format-valid fake credentials used to measure what the scan actually misses rather than reasoning about it — lives with the publishing skill and is not part of this repository. It took the miss rate from 17 of 26 classes down to 2, both of which are prefix-less bare tokens that no pattern can distinguish from ordinary text. Two of the new checks cover classes this project had no rule for at all, including credentials embedded in connection strings.

---

## [v4.2.1] — 2026-08-23

**Two publishing gates were quietly not working. Both had been reporting success.**

### Fixed

- **`dep_check.py` was failing on trees that were perfectly fine.** It reported `97 missing references` and `⛔ STOP` against v4.1.1 and v4.2.0 — both already published, both correct. Classifying all 97 found **zero real misses**: 87% were `$WORK/…` paths, which are files the pipeline *writes during a run*, not files it ships. The rest were gitignored config with a `.example` alongside, CHANGELOG entries naming files that existed at that version, and paths outside the repo.

  A gate that always fails is a gate people learn to skip, which is the same as having no gate. Runtime work-directory roots are now recognised as such; `.gitignore` is read rather than duplicated in a hardcoded list, so a new config file does not resurrect the problem; `.example` counts like `.template`; the CHANGELOG is exempt from path checking; and references outside the repo are reported as a warning instead of a failure — they cannot be resolved by someone who cloned this, but they are worth seeing rather than suppressing.

  97 → 0. Sensitivity was re-checked by deleting a shipped file: the gate names it correctly and exits non-zero. The old `+N more` truncation is gone too — it capped output at five and said nothing useful about the rest.

- **The domain-term scan matched one shape and missed three.** It looked for `<TableName>_<Word>` — asset and localisation keys. It did not look for table *file* references, sheet names, or column names, so a spreadsheet filename, a sheet name, and a column name all passed at zero hits, even though every table involved was listed in the reference map the scan was already reading.

  Now three shapes: the key form, `<TableName>.xlsx`, and sheet/column names. Sheet and column names are only checked inside files that also reference a table file — without that condition the scan returns 96 hits on a clean tree, because a fair number of schema names are also this project's own vocabulary. With it, a clean tree returns 4 and an unsanitised one returns 31. The structural-name dictionary keeps entries of at least 8 characters with two or more capitals appearing in at most two tables; measured against the known cases, that passes all six real ones and rejects the nine generic column names that had been flooding the results.

  The scan runs at both the pre-push and post-push checkpoints. Having it at only one meant the moment of deciding to publish was the unguarded one.

- **Three things the fixed scan caught that the manual pass had not**: the item table's own column names, still hardcoded in `item_dict.js`; one settings key in the labelling rules; and two asset-key examples in comments. A fourth, found while writing this entry: these release notes had themselves named the tables involved.

### Changed

- **`item_dict.js` no longer knows any column names.** The code works in roles — index, name code, category, type, grade, live flag — and the actual column names come from `item_columns` in the systems binding, same as the table bindings in v4.2.0. Omitting a role falls back to the role name, which will not match a real sheet, and the miss is recorded in `skipped[]` rather than silently producing a wrong dictionary.

  > **Upgrading from v4.2.0**: add an `item_columns` block to your systems JSON. See `lib/item_dict.systems.json.template`. Without it the dictionary comes out empty and the pipeline skips item citation (non-blocking), rather than failing.

---

## [v4.2.0] — 2026-08-23

**Two silent failures made loud, one bottleneck cut by 60%, and a name for every item a tester has to pick up.**

### Added
- **Item citation, end to end.** A reproduction step that says "use a crafting material item" does not tell a tester what to pick up. On one 159-row run, 44 rows named only a *type*, and six rows assumed a material that serves two systems at once — a combination that does not exist in the tables at all. Type-only wording cannot distinguish "hard to reproduce" from "impossible to reproduce".

  Three pieces now cover it. `lib/item_dict.js` builds a dictionary by joining the game's own tables — type → representative real items, plus which consumption systems each item crosses. It is a *dictionary generator and nothing else*: it never writes a sentence. `lib/item_cite_gate.js` then decides what a machine can decide without context — a display name shared by many items but cited without an index, a name that is not in the tables at all (i.e. guessed), a single example attached to a sentence that verifies the whole type, and a repeated citation. Those four are confirmed violations. A fifth signal, "type named but no citation", is deliberately *not* a violation: it is a question for the review lens, because whether a citation is needed depends on whether the tester must hold that item, and that needs context the code does not have.

  Zero-count combinations are kept in the output on purpose. "The data contains no such item" is the most valuable thing the dictionary can report, and the design rules use it to raise a spec question instead of deleting the case.

  The table bindings live in config (`item_dict.systems.json.template`), not in the code — every game names its tables differently, and a tool that hardcodes one game's schema is not a tool.

- **`stampGate` — confidence stamping now fails loudly.** A parser returned zero design items, so every sheet row fell through as drift; the applier logged "0 rows coloured, 218 rows drifted" as a single warning and exited 0, and the finalizer reported it as a green check. A sheet with the confidence pass missing entirely looked like a clean run. Zero items, or drift above half the rows, is now a failure with a message that names the likely cause.

- **Evidence pack** (`lib/evidence_pack.js`) — a common envelope written best-effort at the chain's success point.

### Changed
- **Sentence generation runs in parallel** (`TCTEAM_S3_PAR`, default 4). It was the single largest cost in a run. Chunks are independent, so they now go out in waves. Measured on six live chunks: 5m40s wall clock against 14m19s serial — **60.4% saved**, with zero duplicates and zero retries.

  Isolation was the hard part, not the concurrency. stderr logs *and* validation-failure reasons are both split per chunk — sharing either one means a retry prompt gets fed another chunk's failure. Auth and quota exits propagate from the subshell through `wait`; retries stay local to their chunk; and fail-fast is preserved, because a re-entry deletes all chunk output anyway, so continuing to launch work would be pure waste.

- **Coverage ledger chunking** — chunk boundaries are passed as explicit rule-id lists rather than indices, so the model never has to recount the source order.

- **One lock, released.** A second lock nobody had documented was being taken and never released — found in nine spec folders, the oldest 21 days. The edit guard read those ghosts as "a run is in progress" and blocked script edits for three hours after a finished run, while any run *longer* than three hours lost its protection entirely.

- **S3 → S4 input contract** is now checked explicitly; resuming at S4 without the snapshot used to let the lenses proceed on empty input with only a warning.

- **Cross-reference resolution rate** is reported. A run where nothing resolved used to finish silently, which is exactly the run you most need to hear about.

### Rules
- **"Not yet implemented" outranks "needs spec confirmation."** If a feature is scheduled for later, an absent expected value is not a question for the planner — asking produces "it'll be decided when it's built" and the tester has no build to verify against. Of 104 rows in one run, 74 were labelled wrong. Deletion-type items are explicitly excluded: those *are* verifiable now.
- **QA scope directive** — an optional file that narrows what this round verifies. A design once expanded from "is the stat displayed" into "does the stat actually increase", and no review lens caught it, because the lenses did not know the scope.
- **Linked-page prefetch** — resolve unspecified values from pages the spec links to before raising a question. Also documents the opposite case: prose can name a document that does not exist yet.
- **Non-requirement sections** (competitor research, as-is descriptions) no longer become test-case candidates.
- **Re-query gate on cross-reference** — a batch where *everything* missed usually means the query was wrong, not that the knowledge base is empty. Re-querying with shorter noun-only terms flipped one run from 25 unresolved to 17 located / 2 discovered / 8 unresolved.
- **Spec-question hygiene** — do not ask about our own process, do not ask what the document already answers, and when asking for a number, offer candidate values.

### Tests
- New suites for the item dictionary, the citation gate, and the conversion gate; the confidence suite grows to 24 cases. Full deterministic core: **183 passing**.

---

## [v4.1.1] — 2026-07-31

**One cross-reference branch was swallowing the other.**

### Fixed
- **A row with any unresolved dependency ignored its located ones entirely.** The rule was `if (keeps) R3 else if (locates) R4` — exclusive — so `1 keep` and `1 keep + 5 locates` scored identically. The five located dependencies were invisible in both the score and the report. R3 and R4 are now recorded separately, each with its own penalty and its own term list.

  Making them simply additive would have been wrong: `1 keep + 1 locate` (−25 −12 = −37) would score *worse* than `2 keeps` (−33), inverting the meaning of the two branches — a located dependency is a more advanced state than an unresolved one, never a worse one. So the first unresolved dependency sets the base penalty and the rest add at their branch's incremental rate, with the combined total capped at R3's ceiling. Converting a keep into a locate now always improves the score, at every count:

  | 3 unresolved total | penalty |
  |---|---|
  | 3 keeps | −41 |
  | 2 keeps + 1 locate | −38 |
  | 1 keep + 2 locates | −35 |
  | 3 locates | −22 |

  Measured over 30 specs / 3347 test-case rows: **71 rows (2.1%)** had both branches and were losing the locate signal, average −6.2 further points, **17 of them changing grade**.

- **The report's rule appendix was hardcoded and had drifted.** It still listed R7 as a `+8` bonus after v4.1.0 demoted it to a display badge, and it showed R3/R4 as flat `-25`/`-12` with no mention of the count scaling added in the same release. The table is now generated from the rule definitions, so it cannot drift again, and it states the combined R3+R4 ceiling.

### Added
- Test for the ordering invariant: for every total count from 1 to 8, converting a keep into a locate must not increase the penalty. Confidence suite is now 17 tests.

---

## [v4.1.0] — 2026-07-30

**Confidence scoring: measured, tuned, and tested — plus two silent-failure fixes that affected every default install.**

The confidence score (stamped at S7, non-blocking) was shipped without a test suite and without ever being measured against real runs. This release closes both gaps. All findings below come from measurement over live pipeline output, not review.

### Fixed
- **Confidence scoring crashed under the default config.** `crossref_brain: "off"` is the shipped default, and it means `brain_crossref.json` is never written — but the scorer read it (plus `coverage_gaps.json`, `tc_skeleton.json`) with an unguarded `JSON.parse`, so it threw `ENOENT` instead of degrading. Missing inputs now fall back to empty and scoring proceeds on the rules that still have data.
- **`crossref_source` was a documented-but-dead config key.** v4.0.1 added it to `tc_config.json.example`, but `run_pipeline_s1only.sh` hardcoded the index name in the agent prompt, so setting it did nothing. Now read from config, with the previous value as fallback.
- **`run-agent.sh` silently produced nothing under git-bash.** A git-bash `$HOME` — a POSIX path of the form `/c/<user-dir>` — was handed straight to a Windows-native `node`, which resolved it relative to the drive root as a nonexistent `C:\c\...` and failed. The failure mode was the bad part: the agent kept running and reported success while writing no file. Now converts via `cygpath` (with a manual `/c/x` → `C:/x` fallback), passes the path as `process.argv[1]` instead of interpolating it into JS source, and exits non-zero when the agent file is missing.
- **Item-level cross-reference matching leaked the section name into the haystack.** A term that appeared only in the screen/section title — not in the test case line — still penalized that line. 199 TC lines (6.1%) in measurement.

### Changed
- **R3/R4 now scale with the number of unresolved terms.** They were flat, so one unresolved dependency scored identically to ten. Now `R3 = 25 + 8/extra (cap 45)` and `R4 = 12 + 5/extra (cap 25)`, chosen from a coefficient sweep. Effect on a real run: distinct score values 28 → 46, and the two most common scores went from 55.7% of all rows to 42.5% — the score separates cases that used to collapse together.
- **R7 (design-technique correspondence) is now a display-only badge, not a bonus.** It was specified as `+8` gated on "no penalties on this row", but across live runs it fired 71 times and changed the score **0** times — the gate cannot realistically open. It stays visible in the report as a badge; it no longer implies a bonus that never arrives.
- Rule penalties are resolved through a single helper, so a non-scaling rule can no longer be silently clamped by a decorative `cap`.

### Added
- **`tc-team/test/confidence.test.js` — 16 tests, with fixtures.** Locks the item/leaf score tables, R5 stage selectivity, R2 inheritance, R7-as-badge, absence of the section-name leak, count scaling, the `R4 max ≤ R3 min` ordering invariant, operation with cross-reference disabled, and tokenization. Runs under `node tc-team/test/run_all.js` with the rest of the suite.
- **`tc-team/scripts/confidence/sweep.js`** — offline, read-only coefficient sweep. Re-tune the penalties against your own runs and see the score distribution before changing anything; it never writes pipeline output.
- **Silent-miss detector.** When unresolved terms exist but zero items matched them, the HTML report shows a banner and the run warns on stderr. This is exactly how the `crossref_brain: "off"` breakage above stayed invisible — a scorer reporting high confidence because its input never loaded.
- Knowledge-index preparation guide (`docs/`): what the optional cross-reference step actually needs, a three-rung readiness ladder, and the principle that you index your own documents — nothing project-specific ships in this repo.

---

## [v4.0.1] — 2026-07-30

**Setup-completeness patch — closes the gaps between "all files present" and "someone else can actually run it".**

### Fixed
- **Workflow tool requirement was undocumented.** S3 (sentence fan-out) and S4 (adversarial review) run as `Workflow({...})` calls; a fresh install would sail through S0–S2 and halt at S3 with no explanation. Now stated in README scope, PREREQUISITES §5 (with verify step), and the skill itself now stops with an explicit message instead of proceeding blind.
- **`team/tc_config.json.example` restored** (dropped in the v4.0.0 tree cut). It is the only documented way to enable the optional cross-reference step; updated to include `crossref_source` (your own index name — nothing project-specific ships here). Default remains `off`, which skips the step with 100% identical behavior.
- **`context-mode` MCP documented** as the optional dependency behind `crossref_brain: "on"` (PREREQUISITES MCP table + explanation).
- `.gitignore`: added `team/tc_config.json` (machine-local, as its own example file promises) and `.env.local` / `.env.*.local`.
- `package.json` version now tracks releases (was stuck at 1.0.0).
- `scripts/util/dep_check.py` refreshed: path-reference check now covers `.sh` / `.ps1` / `.mjs` (the gap that let a nonexistent `preflight.ps1` instruction survive six weeks) and `tc-team/` relative paths.

---

## [v4.0.0] — 2026-07-29

**Breaking — the `tc-팀-v2` engine has been retired and removed.**
v2 remains permanently available at the `v3.1.0` tag. See *Migrating from v2* in the README.

### Added

#### tc-team — deterministic two-lane pipeline
- `tc-team/lib/` — 14 modules. The LLM writes sentences and makes judgment calls; **deterministic code owns structure, gates, and the coverage ledger.**
- **7 gates**, none of which consult a model: `design_gate`, `content_gate`, `dup_gate`, `origin_gate`, coverage seal, `golden_diff`, `traceability`
- `tc-team/scripts/confidence/` — rule-based (R1–R7) row confidence scoring with **zero LLM calls**; identical input always yields an identical score
- Single sheet touch: assemble and verify locally, write once, read back and diff
- `skills/tc-team/rules/` — 9 rule files as the customisation SSoT; no build step, no synchronised copy
- `agents/tc-team-designer`, `tc-team-대조`, `tc-team-설계검수`
- 13 deterministic test suites

#### Table-cell rule extraction (`tc-team/lib/slicer.js`)
- Rules are now extracted from Markdown **table cells**, not only from bullet and numbered lists. Specs written entirely as tables previously produced rows with no anchor.
- Excludes header rows, separator rows, repeated header rows, change-history rows, image-only cells, and non-prose cells
- Handles Confluence→Markdown conversion flattening nested bullets onto one line
- `--table-min-chars` (default 12) bounds the rule count so the coverage-sealing loop cannot be flooded

#### Ledger format contract (`tc-team/lib/traceability.js`)
- `coverage.json` and `exclusions.json` are plain arrays; wrapped objects are tolerated on read
- Exclusion `reason` is one of three exact values, with prose evidence moved to a `note` field

#### Path portability
- The engine, chain scripts, and both linters now derive their roots from `TCTEAM_PROJECT_ROOT` / `CLAUDE_CONFIG_DIR` or from the script's own location — no absolute paths
- `setup.sh` / `setup.ps1` now substitute placeholders inside `skills/`, `tc-team/`, and `scripts/` as well as `agents/`. Previously rule files kept their placeholders verbatim and every path reference in them was broken after install.

### Removed
- `tc-팀-v2` and the other 9 `*-v2` agents; the per-stage v2 skill directories; `commands/tc-v2.md`; `tc_v3/`
- v2-era pipeline diagram, landing badge, and `docs/tc_pipeline_v2.html`

### Unchanged
- `tc-대시보드`, `tc-이미지매칭`, `haiku` skills and their supporting scripts

### Measured — 277-row production run, 2026-07-29
| Check | Result |
|---|---|
| Sheet read-back diff | 0 |
| Exact duplicate rows reaching the sheet | 0 (prior v2-era run: 3 pairs) |
| Fabricated requirements caught before review | 7 — 5 confirmed and promoted to "spec confirmation needed" |
| Deterministic test suites | 13 ALL GREEN |

---

## [v3.1.0] — 2026-07-13

- `/tc-team` deterministic engine shipped alongside v2 (both engines present)

## [v3.0.0] — 2026-07-13

- tc-v3 deterministic pipeline (preview)

---

## [v2.2.8] — 2026-05-11

### Added

#### 탭 색상 자동 관리 (Tab Color Auto-Management)
- `appscript/tab_manager.gs` — Google Apps Script: 스프레드시트 TC 탭 색상을 PC 결과(H열) 기준으로 자동 판정
  - 미진행: 기본색 / 진행 중(FAIL 없음): 노란색 `#FBBC04` / FAIL 포함: 빨간색 `#EA4335` / 전부 통과: 파란색 `#4285F4`
  - 탭 순서: 대시보드(1) → BVT(Trunk)(2) 고정 → 기본 → 노란 → 빨간 → 파란
- `scripts/util/deploy_appscript.js` — Apps Script 배포 도구 (최초 1회 실행)
- 실행 방식: 대시보드 M3 체크박스 클릭(수동) + 매일 09:00 KST 자동 실행

#### 대시보드 업데이트 내역
- 완료처리 보고 표에 "5. 탭 색상 정렬(M3 버튼)" 항목 추가 (`skills/완료처리/완료처리.md`)
- 파이프라인 완료 보고(`tc-팀-v2.md`)에 탭 색상 정렬 안내 행 추가

### Security
- `.gitignore` 강화 — TC 파이프라인 민감 데이터 제외 규칙 추가
  - `team/specs/` — SHEET_ID·Confluence URL 포함 분석 결과
  - `**/tc_after_fix*.json`, `**/_final_dump.json`, `**/confluence_raw.md`, `**/sheet_info.txt`
  - `credentials/` — OAuth 토큰·클라이언트 시크릿
- `tab_manager.gs` SPREADSHEET_ID 하드코딩 제거 (빈 문자열로 교체, 배포 후 설정)

### Changed
- `agents/tc-팀-v2.md` — description에 `v2.2.8` 버전 표기 추가

---

## [v2.2.7] and earlier

See git history.
