#!/usr/bin/env node
/**
 * chain_helpers.js — run_pipeline_full.sh 전용 결정론 헬퍼 (2026-07-28)
 *
 * 풀체인(S2~S7)이 쓰는 순수 유틸 모음. 파이프라인 lib/와 분리 이유: 이것들은
 * "체인 오케스트레이션" 소유(추출·검증·조립·대조)지 TC 데이터 가공이 아니다.
 *
 * 서브커맨드:
 *   extract-s3-rules <wf_dir>                    S3 문장화 규칙을 tcteam-s3-fmap.js에서 추출 → stdout
 *   extract-s4-lenses <wf_dir> <workdir>         S4 렌즈 3종을 tcteam-s4-review.js에서 추출 → stdout JSON
 *   ranges <skeleton.json> <out.json>            25행 청크 범위 계산 (SKILL.md S3-② 동일)
 *   validate-chunk <skeleton> <chunk> <s> <e>    fmap 청크 검증 (개수·idx범위·d echo) exit 0/1
 *   assemble-fmap <workdir>                      fmap_chunk_*.json → tc_f_map.json (flat, 전체 연속 검증)
 *   cov-ranges <slices> <out.json> [size]        S4 커버리지 청크 범위 + 청크별 rule_id 목록
 *   validate-cov-chunk <ranges> <chunk> <ci>     커버리지 청크 검증 (담당 id·중복·동시등재) exit 0/1
 *   assemble-coverage <workdir>                  cov_chunk_*.json → coverage.json + exclusions.json
 *   validate-json <file> <kind>                  findings|fixplan|coverage|exclusions|labels 구조 검증
 *   readback-diff <final.json> <dump.json>       S6 read-back: A~G+J 0-diff + #ERROR 검사 exit 0/1
 *   remap-coverage <workdir> <idmap.json>        S5 적용·regroup 뒤 coverage.json 옛 번호 → 최종 번호 (지문 대조 · fail-closed)
 *   seal-coverage <workdir>                      봉합 후 coverage.json에 신규 tc_id 결정론 병합
 *   final-report <spec> <workdir> <feature>      final_report.txt 작성 (탭·행수·단계시간·FINAL-6)
 *
 * ⚠ 추출(extract-*)은 워크플로우 파일이 단일 소스(SSoT)가 되게 하는 장치다 —
 *   워크플로우의 규칙 텍스트를 고치면 데스크톱(Workflow 팬아웃)과 체인이 같이 바뀐다.
 *   추출 실패는 조용히 폴백하지 않고 즉사한다(fail-fast — 구조 변경 감지).
 */
'use strict';
const fs = require('fs');
const path = require('path');

function die(msg) { console.error('[chain_helpers] ' + msg); process.exit(1); }
function readJ(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { die('JSON 파싱 실패 ' + p + ': ' + e.message); }
}

// 템플릿 리터럴 본문 추출: 시작 마커 뒤 첫 백틱부터, 이스케이프(\`) 아닌 첫 백틱까지
function extractTemplate(src, marker) {
  const mi = src.indexOf(marker);
  if (mi < 0) die('마커 없음: ' + marker + ' — 워크플로우 구조 변경? 추출기 갱신 필요');
  const start = src.indexOf('`', mi);
  if (start < 0) die('백틱 시작 없음: ' + marker);
  let i = start + 1;
  while (i < src.length) {
    if (src[i] === '`' && src[i - 1] !== '\\') break;
    i++;
  }
  if (i >= src.length) die('백틱 종료 없음: ' + marker);
  return src.slice(start + 1, i).replace(/\\`/g, '`');
}

const [cmd, ...a] = process.argv.slice(2);

if (cmd === 'extract-s3-rules') {
  const src = fs.readFileSync(path.join(a[0], 'tcteam-s3-fmap.js'), 'utf8');
  process.stdout.write(extractTemplate(src, 'const RULES ='));

} else if (cmd === 'extract-s4-lenses') {
  const src = fs.readFileSync(path.join(a[0], 'tcteam-s4-review.js'), 'utf8');
  const W = a[1].replace(/\\/g, '/');
  const out = [];
  const re = /key:\s*'(\w+)',\s*focus:/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const focus = extractTemplate(src, m[0]).replace(/\$\{W\}/g, W);
    out.push({ key: m[1], focus });
  }
  if (out.length !== 3) die('렌즈 3종 기대, ' + out.length + '종 추출 — 워크플로우 구조 변경?');
  process.stdout.write(JSON.stringify(out));

} else if (cmd === 'ranges') {
  const s = readJ(a[0]);
  const n = s.rows.length;
  const R = [];
  for (let i = 0; i < n; i += 25) R.push([i, Math.min(i + 25, n)]);
  fs.writeFileSync(a[1], JSON.stringify({ n, ranges: R }));
  console.log(JSON.stringify({ n, chunks: R.length }));

} else if (cmd === 'validate-chunk') {
  const skel = readJ(a[0]);
  const [s, e] = [parseInt(a[2], 10), parseInt(a[3], 10)];
  let ch;
  try { ch = JSON.parse(fs.readFileSync(a[1], 'utf8')); }
  catch (err) { console.log('청크 파일 없음/파싱 실패: ' + err.message); process.exit(1); }
  const rows = ch && ch.rows;
  if (!Array.isArray(rows)) { console.log('rows 배열 아님'); process.exit(1); }
  if (rows.length !== e - s) { console.log(`개수 불일치: ${rows.length} ≠ ${e - s}`); process.exit(1); }
  const skelByIdx = new Map(skel.rows.map(r => [r.idx, r]));
  for (const r of rows) {
    if (typeof r.idx !== 'number' || r.idx < s || r.idx >= e) { console.log('idx 범위 밖: ' + r.idx); process.exit(1); }
    const sk = skelByIdx.get(r.idx);
    if (!sk) { console.log('skeleton에 없는 idx: ' + r.idx); process.exit(1); }
    if (r.d !== sk.d) { console.log(`d echo 불일치 idx=${r.idx}`); process.exit(1); }
    if (typeof r.f !== 'string' || !r.f.trim()) { console.log('f 비어있음 idx=' + r.idx); process.exit(1); }
  }
  console.log('ok');

} else if (cmd === 'assemble-fmap') {
  const W = a[0];
  const skel = readJ(path.join(W, 'tc_skeleton.json'));
  const n = skel.rows.length;
  const all = [];
  for (const f of fs.readdirSync(W)) {
    if (/^fmap_chunk_\d+\.json$/.test(f)) {
      const ch = readJ(path.join(W, f));
      all.push(...(ch.rows || []));
    }
  }
  all.sort((x, y) => x.idx - y.idx);
  if (all.length !== n) die(`fmap 총 개수 ${all.length} ≠ 골격 ${n}`);
  for (let i = 0; i < n; i++) if (all[i].idx !== i) die(`idx 연속성 깨짐: 위치 ${i}에 idx ${all[i].idx}`);
  fs.writeFileSync(path.join(W, 'tc_f_map.json'), JSON.stringify(all, null, 1));
  console.log(JSON.stringify({ ok: true, count: n }));

} else if (cmd === 'cov-ranges') {
  // S4 커버리지 청크 범위. 청크 경계를 인덱스가 아니라 **rule_id 목록**으로 넘긴다 —
  // 인덱스만 주면 LLM이 slices.json 순서를 다시 세어야 해서 경계에서 어긋난다. id 대조는 결정론.
  const s = readJ(a[0]);
  const rules = s.rules || [];
  const size = Math.max(1, parseInt(a[2] || '50', 10));
  const chunks = [];
  for (let i = 0; i < rules.length; i += size) {
    const part = rules.slice(i, i + size);
    chunks.push({ s: i, e: i + part.length, ids: part.map(r => r.rule_id) });
  }
  // rules 0개는 즉사시키지 않는다 — 호출부가 빈 원장으로 단락시킨다(구 동작 보존).
  fs.writeFileSync(a[1], JSON.stringify({ n: rules.length, size, chunks }));
  console.log(JSON.stringify({ n: rules.length, chunks: chunks.length, size }));

} else if (cmd === 'validate-cov-chunk') {
  const rg = readJ(a[0]);
  const spec = rg.chunks[parseInt(a[2], 10)];
  if (!spec) { console.log('청크 인덱스 밖: ' + a[2]); process.exit(1); }
  let ch;
  try { ch = JSON.parse(fs.readFileSync(a[1], 'utf8')); }
  catch (err) { console.log('청크 파일 없음/파싱 실패: ' + err.message); process.exit(1); }
  const cov = ch && ch.coverage, ex = ch && ch.exclusions;
  if (!Array.isArray(cov) || !Array.isArray(ex)) { console.log('coverage/exclusions 배열 아님'); process.exit(1); }
  const allow = new Set(spec.ids);
  const seen = new Set();
  for (const c of cov) {
    if (!c.rule_id || !Array.isArray(c.tc_ids)) { console.log('coverage 항목 불량'); process.exit(1); }
    if (!allow.has(c.rule_id)) { console.log('담당 밖 rule_id: ' + c.rule_id); process.exit(1); }
    if (seen.has(c.rule_id)) { console.log('중복 rule_id: ' + c.rule_id); process.exit(1); }
    if (!c.tc_ids.length) { console.log('tc_ids 비어있음(커버면 1개 이상): ' + c.rule_id); process.exit(1); }
    seen.add(c.rule_id);
  }
  for (const x of ex) {
    if (!x.rule_id || !['타기획서', '비TC성서술', '중복규칙'].includes(x.reason)) { console.log('제외 사유 불량: ' + (x && x.reason)); process.exit(1); }
    if (!allow.has(x.rule_id)) { console.log('담당 밖 rule_id: ' + x.rule_id); process.exit(1); }
    if (seen.has(x.rule_id)) { console.log('커버·제외 동시 등재: ' + x.rule_id); process.exit(1); }
    seen.add(x.rule_id);
  }
  console.log('ok');

} else if (cmd === 'assemble-coverage') {
  // 청크 산출을 합친다. 미커버 규칙은 어느 배열에도 없는 것이 정상(M-021) — 완전성은 요구하지 않고,
  // 대신 청크 간 rule_id 중복·동시등재만 막는다(traceability가 미커버를 따로 판정하므로).
  const W = a[0];
  const files = fs.readdirSync(W).filter(f => /^cov_chunk_\d+\.json$/.test(f))
    .sort((x, y) => parseInt(x.match(/\d+/)[0], 10) - parseInt(y.match(/\d+/)[0], 10));
  if (!files.length) die('cov_chunk_*.json 없음');
  const cov = [], ex = [], seen = new Map();
  for (const f of files) {
    const ch = readJ(path.join(W, f));
    for (const c of (ch.coverage || [])) {
      if (seen.has(c.rule_id)) die(`rule_id 중복(${seen.get(c.rule_id)} ↔ ${f}): ${c.rule_id}`);
      seen.set(c.rule_id, f); cov.push(c);
    }
    for (const x of (ch.exclusions || [])) {
      if (seen.has(x.rule_id)) die(`rule_id 중복/동시등재(${seen.get(x.rule_id)} ↔ ${f}): ${x.rule_id}`);
      seen.set(x.rule_id, f); ex.push(x);
    }
  }
  fs.writeFileSync(path.join(W, 'coverage.json'), JSON.stringify(cov, null, 1));
  fs.writeFileSync(path.join(W, 'exclusions.json'), JSON.stringify(ex, null, 1));
  console.log(JSON.stringify({ ok: true, chunks: files.length, covered: cov.length, excluded: ex.length }));

} else if (cmd === 'validate-json') {
  const j = readJ(a[0]);
  const kind = a[1];
  const bad = (m) => { console.log(m); process.exit(1); };
  if (kind === 'findings') {
    if (!Array.isArray(j.findings)) bad('findings 배열 아님');
    for (const f of j.findings) if (!f.tc_id || !f.severity || !f.issue) bad('finding 필수키 누락');
  } else if (kind === 'fixplan') {
    if (!Array.isArray(j.patches)) bad('patches 배열 아님');
    const validJ = v => typeof v === 'string' &&
      (['', '추후 구현', '구현 우선순위 낮음', '업무 확인사항', '기획 확인 필요', '서버팀 문의 필요', '클라팀 문의 필요', '서버팀 문의 필요, 클라팀 문의 필요'].includes(v.trim()) ||
       /^BUG-\d+$/.test(v.trim()));
    for (const p of j.patches) {
      if (!['edit_cell', 'add_row', 'delete_row'].includes(p.op)) bad('op 불량: ' + p.op);
      if (!p.reason) bad('reason 누락');
      if (p.op === 'edit_cell' && p.col === 'J' && !validJ(p.after))
        bad('J열 플래그 불량: ' + p.tc_id);
      if (p.op === 'add_row' && (!p.row || !validJ(p.row.j === undefined ? '' : p.row.j)))
        bad('신규행 J열 플래그 불량: ' + p.after_tc_id);
    }
  } else if (kind === 'coverage') {
    if (!Array.isArray(j)) bad('coverage 배열 아님');
    for (const c of j) if (!c.rule_id || !Array.isArray(c.tc_ids)) bad('coverage 항목 불량');
  } else if (kind === 'exclusions') {
    if (!Array.isArray(j)) bad('exclusions 배열 아님');
    for (const x of j) if (!x.rule_id || !['타기획서', '비TC성서술', '중복규칙'].includes(x.reason)) bad('제외 사유 불량: ' + (x && x.reason));
  } else if (kind === 'labels') {
    if (!j || typeof j !== 'object' || !Array.isArray(j['업무확인'] || j['기획확인'])) bad('_labels.json: 업무확인 배열 없음');
  } else bad('알 수 없는 kind: ' + kind);
  console.log('ok');

} else if (cmd === 'readback-diff') {
  // final.json rows: 10열 [A..J] (인덱스 0..9). dump: read_gsheet_data.js 출력 {rows:[[...]]}.
  // tc_id(A열, 숫자 3자리 이상) 조인으로 A~G + 비고 비교 — 헤더/패널 행 오프셋에 강건.
  // ⚠ final과 시트는 열 수가 다르다: 시트는 11열(… I=모바일결과, J=링크, K=비고)이고
  //   final의 10번째(인덱스 9)는 sheet_write PICK7=[1,2,3,4,5,6,9]가 비고로 보내는 값이다.
  //   → 비고는 final 9 ↔ 시트 10 으로 대응시켜야 한다. 같은 인덱스(9)끼리 비교하면 시트의 J(링크,
  //   항상 공백)와 대조하게 되어, 비고가 채워진 스펙에서 전량 오탐한다.
  //   [경위] 생성 양식이 개선되며 시트에 '링크' 열(J)이 추가돼 11열이 됐고, 비교기가 따라가지 못했다.
  //   비고가 전부 공백이던 스펙에서는 양쪽 다 공백이라 드러나지 않다가, 추후구현이 많은 스펙에서
  //   표면화됐다 (2026-09-04 기능N: 104행 전량 오탐으로 S6 정지).
  const fin = readJ(a[0]);
  const dump = readJ(a[1]);
  const finRows = fin.rows || fin;
  // S5 padStart(3) emits three digits only until the sheet exceeds 999 rows;
  // keep the ID as text (including leading zeroes) but accept all standard widths.
  const isId = (v) => typeof v === 'string' && /^\d{3,}$/.test(v.trim());
  const norm = (v) => String(v == null ? '' : v).replace(/\r\n/g, '\n').trim();
  const dumpById = new Map();
  let errCells = 0;
  // 시트는 동일 분류를 최상단 1회만 표기(dedup, tc-생성 V-07)하고 final.json은 전 행 채움(L4-02 계약).
  // → 덤프의 B/C/D를 fill-down으로 복원한 뒤 비교한다. (2026-07-28: 미적용 시 dedup 행마다 오탐,
  //    기능AF_v2 첫 풀체인에서 1023건 오탐으로 발각 — S6이 항상 정지하던 결함)
  const carry = ['', '', ''];
  for (const r of (dump.rows || [])) {
    for (const c of r) if (typeof c === 'string' && (c.includes('#ERROR!') || c.includes('#REF!'))) errCells++;
    if (r.length && isId(String(r[0]))) {
      for (let ci = 1; ci <= 3; ci++) {
        const v = String(r[ci] == null ? '' : r[ci]).trim();
        if (v) carry[ci - 1] = v; else r[ci] = carry[ci - 1];
      }
      dumpById.set(String(r[0]).trim(), r);
    }
  }
  if (errCells) { console.log(`시트 평가 오류 셀 ${errCells}건 (#ERROR!/#REF!)`); process.exit(1); }
  // [final 인덱스, dump(시트) 인덱스]
  const COLS = [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6], [9, 10]];
  let diffs = 0;
  for (const fr of finRows) {
    const id = String(fr[0]).trim();
    const dr = dumpById.get(id);
    if (!dr) { console.log('시트에 없는 tc_id: ' + id); diffs++; continue; }
    for (const [fi, di] of COLS) {
      if (norm(fr[fi]) !== norm(dr[di])) {
        if (diffs < 5) console.log(`diff tc_id=${id} col=${'ABCDEFGHIJK'[di]}: [${norm(fr[fi]).slice(0, 40)}] ≠ [${norm(dr[di]).slice(0, 40)}]`);
        diffs++;
      }
    }
  }
  if (dumpById.size !== finRows.length) { console.log(`행수 불일치: 시트 ${dumpById.size} ≠ 최종본 ${finRows.length}`); diffs++; }
  if (diffs) { console.log(`read-back diff ${diffs}건`); process.exit(1); }
  console.log('0-diff ok (' + finRows.length + '행)');

} else if (cmd === 'remap-coverage') {
  // S5 apply_fix_plan(--idmap) + regroup 뒤: coverage.json 의 S4(스냅샷) 번호를 최종 번호로 고친다 (2026-11-06).
  //   ① 표가 만든 «예상 최종본» 지문 = 실제 tcteam_tc_final.json 지문이어야 고친다 — 다르면 원장 손대지 않고 exit 1.
  //   ② 표에도 삭제 목록에도 없는 번호가 있으면 exit 1(원장이 이 스냅샷 것이 아니다).
  //   ③ 지운 TC 로만 덮이던 규칙은 tc_ids 가 비어 미커버가 된다 — 뒤이은 traceability 봉합 루프가 다시 전개한다.
  //   성공하면 coverage_idspace.json 에 최종 지문을 남긴다 — quality_report 가 «같은 번호 기준인지» 대 본다.
  const { rowsDigest, remapCoverage } = require('../lib/id_space');
  const [W, mapPath] = a;
  if (!W || !mapPath) die('사용: remap-coverage <workdir> <idmap.json>');
  const idmap = readJ(mapPath);
  const fin = readJ(path.join(W, 'tcteam_tc_final.json'));
  const finRows = fin.rows || fin;
  const dg = rowsDigest(finRows);
  if (dg !== idmap.final_digest) die(`remap-coverage: 최종본 지문 불일치 — 표 ${String(idmap.final_digest).slice(0, 12)} / 실제 ${dg.slice(0, 12)} (행 ${idmap.final_rows}/${finRows.length}). apply 와 remap 사이에 최종본이 바뀌었다 — 원장은 고치지 않았다`);
  const covPath = path.join(W, 'coverage.json');
  const res = remapCoverage(readJ(covPath), idmap);
  if (res.unknown.length) die('remap-coverage: 번호 표에 없는 tc_id ' + res.unknown.length + '개 — ' + JSON.stringify(res.unknown.slice(0, 5)) + ' (원장이 이 스냅샷 기준이 아니다) — 원장은 고치지 않았다');
  const moved = Object.entries(idmap.map).filter(([o, n]) => o !== n).length;
  fs.writeFileSync(covPath + '.tmp', JSON.stringify(res.coverage, null, 1)); fs.renameSync(covPath + '.tmp', covPath);
  const sp = path.join(W, 'coverage_idspace.json');
  fs.writeFileSync(sp + '.tmp', JSON.stringify({ final_digest: dg, final_rows: finRows.length, source: path.basename(mapPath) }, null, 1));
  fs.renameSync(sp + '.tmp', sp);
  console.log(`remap-coverage ok — 번호 바뀐 TC ${moved} · 지운 TC 연결 ${res.dropped.length} · 비게 된 규칙 ${res.emptied.length}${res.emptied.length ? ' (' + res.emptied.join(', ') + ')' : ''}`);

} else if (cmd === 'seal-coverage') {
  // 봉합 add_row 적용 후: coverage_seal.json의 f 전문을 tcteam_tc_final.json에서 찾아
  // 신규 tc_id를 회수, coverage.json에 병합 (id 산술 리맵 금지 — 내용 조인, SKILL S5 규칙).
  const W = a[0];
  const fin = readJ(path.join(W, 'tcteam_tc_final.json'));
  const finRows = fin.rows || fin;
  const seal = readJ(path.join(W, 'coverage_seal.json'));
  const cov = readJ(path.join(W, 'coverage.json'));
  const norm = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const byF = new Map(finRows.map(r => [norm(r[5]), String(r[0]).trim()]));   // F열(5) → tc_id
  const unmatched = [];
  for (const s of seal) {
    const ids = [];
    for (const ft of (s.f_texts || [])) {
      const id = byF.get(norm(ft));
      if (id) ids.push(id); else unmatched.push({ rule_id: s.rule_id, f: String(ft).slice(0, 60) });
    }
    if (ids.length) {
      const ex = cov.find(c => c.rule_id === s.rule_id);
      if (ex) ex.tc_ids = [...new Set([...ex.tc_ids, ...ids])];
      else cov.push({ rule_id: s.rule_id, tc_ids: ids, note: '봉합 루프(add_row)로 커버' });
    }
  }
  fs.writeFileSync(path.join(W, 'coverage.json'), JSON.stringify(cov, null, 1));
  if (unmatched.length) { console.log('f 전문 미매칭: ' + JSON.stringify(unmatched)); process.exit(1); }
  console.log('seal-coverage ok');

} else if (cmd === 'final-report') {
  const [SPEC, W, FEAT] = a;
  // 실제 탭명은 sheet_write가 WORK/sheet_info.txt 에 갱신(_vN 해석) — WORK 우선, SPEC 폴백.
  const readSi = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return ''; } };
  const siW = readSi(path.join(W, 'sheet_info.txt'));
  const siS = readSi(path.join(SPEC, 'sheet_info.txt'));
  const tab = ((siW.match(/^TAB_NAME=(.*)$/m) || siS.match(/^TAB_NAME=(.*)$/m)) || [, FEAT])[1].trim();
  const sheetId = ((siS.match(/^SHEET_ID=(.*)$/m) || siW.match(/^SHEET_ID=(.*)$/m)) || [, ''])[1].trim();
  const fin = readJ(path.join(W, 'tcteam_tc_final.json'));
  const rows = (fin.rows || fin).length;
  let times = '';
  try { times = fs.readFileSync(path.join(W, '.stage_times.txt'), 'utf8').trim(); } catch (e) { /* 없으면 생략 */ }
  const timeLine = times ? times.split('\n').map(l => l.replace('=', ' ')).join(' · ') : '(미기록)';
  // FINAL 실패 배너(finalize.sh) — 있으면 보고 최상단에 그대로 올린다.
  // 2026-08-07 실사고: L/M 패널이 통째로 빠졌는데 완주 보고는 ✅로 끝나 사흘간 아무도 몰랐다.
  // 2026-08-16 실사고: 확신도가 통째로 빠졌는데(점수 0건) FINAL-0:✓로 완주 보고 — 같은 통에 넣는다.
  const alerts = ['.final0_alert.txt', '.final5_alert.txt', '.quality_report_alert.txt'].map((f) => {
    try { return fs.readFileSync(path.join(SPEC, f), 'utf8').trim(); } catch (e) { return ''; }
  }).filter(Boolean);
  const alert5 = alerts.join('\n');
  // FINAL-5 경고(finalize.sh) — 기재는 됐고 문구만 손볼 건. alert5 와 통을 나눈 이유:
  //   alert5 는 헤더를 ⚠(일부 실패)로 뒤집는데, 금지 어휘는 기재가 성공한 건이라
  //   같은 통에 넣으면 성공한 런이 실패로 보고된다. 심각도가 달라 파일도 다르다.
  // 2026-08-10 실측: 규칙 도입 후 라벨 77건 중 9건에 금지어가 남았는데 chain.log 에만 떠 아무도 못 봤다.
  let notice5 = '';
  try { notice5 = fs.readFileSync(path.join(SPEC, '.final5_notice.txt'), 'utf8').trim(); } catch (e) { /* 없으면 정상 */ }
  // 소분류 치트 메모(FINAL-5 치트 — lib/cheat_memo.js). 실패해도 런은 성공이라 notice 자리.
  let cheatNotice = '';
  try { cheatNotice = fs.readFileSync(path.join(SPEC, '.cheat_memo_notice.txt'), 'utf8').trim(); } catch (e) { /* 안 돈 런 */ }
  // 업무확인 패널에서 뺀 질문(tc-team/lib/crossref_labels_annotate.js) — 성공한 런의 **검토 요청**이라 notice 자리.
  // 2026-09-11 꼬리표 주입 → 필터 전환: 과신한 apply 가 이제 질문을 조용히 지운다(실측 1/6 — 원문 모순 질의를
  //   관련 규칙을 찾은 것만으로 「답 있음」 처리). 파일(_labels_removed.json)만 두면 아무도 안 열어 보고에 올린다.
  let removed5 = '';
  try { removed5 = fs.readFileSync(path.join(SPEC, '.final5_removed.txt'), 'utf8').trim(); } catch (e) { /* 없으면 정상 */ }
  // 5a 거르기에서 뺀 질문(_labels_dropped.json · finalize.sh FINAL-5a · 2026-10-02) — 위 S7 제거와 같은 이유로 보고에 올린다:
  //   「답 있음」·「테스트 무관」 판정이 과신이면 질문이 조용히 사라진다. 「묶음」은 다른 질문에 합쳐 패널에 남으므로 건수만 센다.
  let dropped5 = '';
  try {
    const all = JSON.parse(fs.readFileSync(path.join(SPEC, '_labels_dropped.json'), 'utf8'))['뺀질문'];
    if (!Array.isArray(all)) throw new Error('뺀질문 배열 없음');
    const gone = all.filter(x => x && x['갈래'] !== '묶음');
    const merged = all.length - gone.length;
    if (all.length) {
      const lines = gone.slice(0, 15).map(x => `   · [${x['갈래'] || '?'}] ${String(x['질문'] || '').split('\n')[0]}  ← ${x['근거'] || '(근거 없음)'}`);
      if (gone.length > 15) lines.push(`   · … 외 ${gone.length - 15}건`);
      dropped5 = [
        `🔎 질문 단계(5a)에서 뺀 질문 ${gone.length}건${merged ? ` · 다른 질문에 묶은 것 ${merged}건` : ''} — 답이 이미 있거나 답 없이도 TC가 써진다고 판정했습니다. 한 번 훑어 주세요(판정이 과신이면 질문이 조용히 사라집니다).`,
        ...lines,
        '   전체 근거: _labels_dropped.json',
      ].join('\n');
    }
  } catch (e) {
    // 없으면 정상(구 런·5a 실패). 있는데 못 읽으면 뺀 질문을 아무도 못 본다 — 조용히 넘기지 않는다.
    if (e.code !== 'ENOENT') dropped5 = `⚠ 질문 단계(5a) 거르기 기록(_labels_dropped.json)을 읽지 못했습니다 — 뺀 질문을 확인할 수 없습니다 (${e.message})`;
  }
  // 기획 답을 기다리는데 패널에 질문이 없는 TC(finalize.sh FINAL-5a · lib/waiting_tcs.js · 2026-11-06) — 교정 라운드 뒤에도 남은 것만 온다.
  let waiting5 = '';
  try { waiting5 = fs.readFileSync(path.join(SPEC, '.final5_waiting.txt'), 'utf8').trim(); } catch (e) { /* 없으면 정상 */ }
  // 비고 「업무 확인사항」인데 패널·팀 문의 어느 쪽으로도 정해지지 않은 TC, 또는 재분류 실패(finalize.sh FINAL-5 · lib/note_reclass.js · 2026-12-03).
  let note5 = '';
  try { note5 = fs.readFileSync(path.join(SPEC, '.final5_note.txt'), 'utf8').trim(); } catch (e) { /* 없으면 정상 */ }
  // 도장 묶음(lib/dup_gate.js stamps · 2026-11-13) — 같은 틀 문장이 소분류 3곳 이상에 찍힌 묶음. 위반이 아니라 훑어볼 숫자라 notice 자리.
  //   배경: 최신 20런 7,502행 중 도장형 456행이 chain.log 유사 쌍 목록에만 묻혀 아무도 못 봤다.
  let stamps = '';
  try {
    const d = JSON.parse(fs.readFileSync(path.join(W, 'dup_report_final.json'), 'utf8'));
    if (Array.isArray(d.stamps) && d.stamps.length) {
      const top = d.stamps.slice(0, 3).map(s => `   · ${s.size}행·소분류 ${s.classes}곳 — ${String(s.text).slice(0, 70)}`);
      stamps = [
        `🔎 도장 묶음 ${d.stamps.length}개 · ${d.stamps.reduce((n, s) => n + s.size, 0)}행 — 같은 틀 문장이 소분류 3곳 이상에 반복됩니다. 정당한 전개일 수 있으니 한 번 훑어 주세요.`,
        ...top,
        '   전체: dup_report_final.json 의 stamps',
      ].join('\n');
    }
  } catch (e) { /* 없거나 구 형식(stamps 없음)이면 줄 없음 — 리포트용이라 조용히 넘긴다 */ }
  // 리뷰가 「재현 수단 필요」로 남긴 것(S4 판정 프롬프트의 「재현 수단」 규칙 · 2026-11-18) — 판정자가 fix_plan.json rationale 에
  //   「재현 수단 필요: <tc_id> <무엇>」 줄로만 남기고 TC 문장에는 넣지 않은 항목. 파일에만 두면 아무도 안 열어 보고에 올린다.
  //   위반이 아니라 「수단이 있으면 알려 달라」는 요청이라 notice 자리. 줄이 없으면(구 런·해당 없음) 아무것도 안 싣는다.
  let means = '';
  try {
    const fp = JSON.parse(fs.readFileSync(path.join(W, 'fix_plan.json'), 'utf8'));
    const items = [...String(fp.rationale || '').matchAll(/재현 수단 필요:\s*([^\n]+)/g)].map(m => m[1].trim()).filter(Boolean);
    if (items.length) {
      // 판정자가 적은 번호는 S4 스냅샷 번호다 — S5 가 행을 끼우고 지우면 최종 번호와 어긋난다(coverage 원장과 같은 문제 · lib/id_space.js).
      //   옛→새 번호 표(idmap_s5 → idmap_seal)가 있고 그 끝 행 수가 최종본과 맞을 때만 최종 번호로 바꾼다. 못 바꾸면 그대로 두고 그 사실을 적는다.
      const loadMap = (f) => { try { return JSON.parse(fs.readFileSync(path.join(W, f), 'utf8')); } catch (e) { return null; } };
      const maps = ['idmap_s5.json', 'idmap_seal.json'].map(loadMap).filter(Boolean);
      const trusted = maps.length > 0 && maps[maps.length - 1].final_rows === rows;
      const toFinal = (id) => {   // 최종 번호 · '삭제' · null(모름)
        let cur = id;
        for (const m of maps) {
          if ((m.deleted || []).map(String).includes(cur)) return '삭제';
          const n = (m.map || {})[cur];
          if (!n) return null;
          cur = String(n);
        }
        return cur;
      };
      let unmapped = !trusted;
      const shown = items.map((x) => {
        const m = x.match(/^(\d{3,})(\s.*)?$/);
        if (!trusted || !m) { if (!m) unmapped = true; return x; }
        const fin = toFinal(m[1]);
        if (fin === null) { unmapped = true; return x; }
        if (fin === '삭제') return `(리뷰 때 ${m[1]} · 그 뒤 삭제된 TC)${m[2] || ''}`;
        return fin === m[1] ? x : `${fin}${m[2] || ''} (리뷰 때 ${m[1]})`;
      });
      const lines = shown.slice(0, 15).map(x => `   · ${x}`);
      if (shown.length > 15) lines.push(`   · … 외 ${shown.length - 15}건`);
      means = [
        `🔎 리뷰가 「재현 수단 필요」로 남긴 것 ${items.length}건 — 화면에서 볼 수 없는 기록·설정값에 기대야 해 TC 문장에 넣지 않았습니다. 쓸 수 있는 수단(로그·치트·GM 명령)이 있으면 알려 주세요.`,
        ...lines,
        unmapped ? '   ⚠ 최종 번호로 못 바꾼 줄이 있습니다 — 그 줄의 번호는 리뷰 시점(수정 적용 전) 기준입니다.' : '',
        '   전체: fix_plan.json 의 rationale',
      ].filter(Boolean).join('\n');
    }
  } catch (e) { /* fix_plan 없음(S4 안 돈 런)·구 형식이면 줄 없음 — 리포트용이라 조용히 넘긴다 */ }
  let quality = '';
  try {
    if (fs.existsSync(path.join(W, '.quality_report_alert.txt'))) throw new Error('생성 실패 알림 확인');
    // readJ exits the process for mandatory inputs; optional legacy reports must remain catchable.
    const q = JSON.parse(fs.readFileSync(path.join(W, 'quality_report.json'), 'utf8'));
    const pct = n => n === null ? '대상 없음' : (n * 100).toFixed(2) + '%';
    quality = `품질 보고서: ${path.join(W, 'quality_report.html')} / quality_report.md\n` +
      `규칙 ${q.coverage.rules} · TC 연결 ${q.coverage.covered} · 제외 ${q.coverage.excluded} · 미커버 ${q.coverage.uncovered}\n` +
      `TC 직접 연결 ${pct(q.coverage.direct_rate)} · 제외 후 대상 연결 ${pct(q.coverage.scoped_rate)} · 연결/제외 처리 ${pct(q.coverage.accounted_rate)}\n` +
      `검토 알림 ${q.warnings.length}건 · 제품 테스트 실행 결과와 별개`;
  } catch (e) { quality = `⚠ 품질 보고서 미확인 — ${e.message}`; }
  const report = [
    alert5,
    `${alert5 ? '⚠ tc-team 풀체인 완료(일부 실패)' : '✅ tc-team 풀체인 완료'} — 탭 \`${tab}\` · ${rows}행`,
    sheetId ? `https://docs.google.com/spreadsheets/d/${sheetId}/edit` : '',
    `단계 시간(초): ${timeLine}`,
    quality,
    cheatNotice,
    notice5,
    waiting5,
    note5,
    stamps,
    means,
    dropped5,
    removed5,
    '',
    '🖼 이미지 매칭(선택): 시각자료가 필요한 TC가 있으면 "/tc-이미지매칭"으로 수동 추가할 수 있습니다. (비-기본기능 10~20% 권장 / 파이프라인 자동 미포함)',
    '🧪 테스트 데이터 셋팅(선택): 테스트 데이터 생성 요청 라벨이 필요하면 "테스트 데이터 라벨링 해줘"로 수동 추가할 수 있습니다. (기준: 같은 폴더 라벨링_기준.md / 파이프라인 자동 미포함)',
  ].filter(Boolean).join('\n');
  fs.writeFileSync(path.join(SPEC, 'final_report.txt'), report);
  console.log('final-report ok');

} else {
  die('알 수 없는 서브커맨드: ' + cmd);
}
