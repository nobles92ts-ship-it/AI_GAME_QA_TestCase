#!/usr/bin/env node
/**
 * note_reclass.js — 비고 「업무 확인사항」 TC 를 패널 결과에 맞춰 다시 나눈다 (결정론 · 2026-12-03)
 *
 * 배경(기능BV · 기능AI_시스템_개선 두 런 연속):
 *   FINAL-5a 가 질문을 「서버팀 몫」「답 있음」으로 패널에서 빼도, 그 질문에 딸린 TC 의 비고는
 *   「업무 확인사항」 그대로 남았다. 기능AI: 패널 질문 1개 · 비고 「업무 확인사항」 10행 · 서버팀/클라팀 0행.
 *   무법자는 사람이 손으로 옮겼다. 패널과 비고가 서로 다른 말을 한다.
 *
 * 흐름: extract(5a 앞) → 5a 가 _note_cover.json 을 씀 → check(빠진 TC 교정 라운드) → apply(5b 뒤, 시트 K열).
 *
 * 서브커맨드:
 *   extract <SPEC>  tcteam_tc_final.json → $SPEC/_note_tcs.json {"업무확인TC":[{"tc_id","문장"}]} · stdout `flagged N`
 *   check <SPEC>    _note_tcs.json × _note_cover.json × _labels.json — 값이 없거나 틀린 TC 를 `unassigned <id>` 로 찍는다.
 *                   exit 0=전부 정해짐(또는 대상 0) / 3=안 정해진 TC 있음 / 1=오류
 *   apply <SPEC> --sheet-id <ID> --tab <TAB> [--dry]
 *                   시트 비고 칸이 아직 「업무 확인사항」인 행만 바꾼다(사람이 고친 값은 안 건드림).
 *                   「패널 N」= 그대로 둠 · 팀 값 = 그 값 · 「없음」= 빈칸. tcteam_tc_final.json 도 같이 고친다.
 *                   stdout 요약 한 줄 `reclass 서버 a · 클라 b · 둘다 c · 비움 d · 유지 e`
 *
 * 덮개 형식(_note_cover.json): {"비고": {"<TC ID>": "패널 3" | "서버팀 문의 필요" | "클라팀 문의 필요"
 *                                         | "서버팀 문의 필요, 클라팀 문의 필요" | "없음: <답이 있는 곳 또는 묻지 않는 이유>"}}
 * ⚠ 기획 답을 기다리는 TC(_waiting_tcs.json)는 여기서 비우지 않는다 — waiting_tcs.js 가 따로 지킨다.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const FLAGS = ['업무 확인사항', '기획 확인 필요']; // 2026-12-02 용어 통일 — 옛 값도 받는다
const TEAM = ['서버팀 문의 필요', '클라팀 문의 필요', '서버팀 문의 필요, 클라팀 문의 필요'];

function readJSON(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new Error(`${path.basename(p)} 읽기 실패: ${e.message}`);
  }
}

function finalTable(spec) {
  const p = path.join(spec, 'tcteam_tc_final.json');
  const t = readJSON(p);
  if (!t) return null;
  const headers = t.headers || [];
  return {
    p, t, rows: Array.isArray(t) ? t : (t.rows || []),
    idI: Math.max(0, headers.indexOf('TC ID')),
    stepI: headers.indexOf('재현 스탭') >= 0 ? headers.indexOf('재현 스탭') : 5,
    noteI: headers.indexOf('비고') >= 0 ? headers.indexOf('비고') : 9,
  };
}

const isFlag = (v) => FLAGS.includes(String(v || '').trim());

function extract(spec) {
  const f = finalTable(spec);
  if (!f) return [];
  return f.rows.filter((r) => Array.isArray(r) && isFlag(r[f.noteI]))
    .map((r) => ({ tc_id: String(r[f.idI]), 문장: String(r[f.stepI] || '') }));
}

// 값 하나를 해석 — {kind:'panel'|'team'|'none', value} 또는 null(틀림)
function parse(v, panelSize) {
  const s = String(v || '').trim();
  const m = s.match(/^패널\s*(\d+)$/);
  if (m) return Number(m[1]) >= 1 && Number(m[1]) <= panelSize ? { kind: 'panel' } : null;
  if (TEAM.includes(s)) return { kind: 'team', value: s };
  // 「답 있음: 근거」 = 5a 가 질문을 뺀 사유 어휘 그대로 — 뜻이 「없음」과 같다 (2026-12-04 브로치 052 실측)
  if (/^(없음|답\s*있음)\s*:\s*\S/.test(s)) return { kind: 'none', value: '' };
  return null;
}

function load(spec) {
  const list = ((readJSON(path.join(spec, '_note_tcs.json')) || {})['업무확인TC']) || [];
  const cover = ((readJSON(path.join(spec, '_note_cover.json')) || {})['비고']) || {};
  const labels = readJSON(path.join(spec, '_labels.json')) || {};
  const panel = (labels['업무확인'] || labels['기획확인'] || []).length;
  const waiting = new Set((((readJSON(path.join(spec, '_waiting_tcs.json')) || {})['기다리는TC']) || []).map((x) => String(x.tc_id)));
  return { list, cover, panel, waiting };
}

function check(spec) {
  const { list, cover, panel, waiting } = load(spec);
  const bad = [];
  for (const { tc_id } of list) {
    const r = parse(cover[tc_id], panel);
    // 답을 기다리는 TC 는 패널 질문이 있어야 한다 — 팀·없음으로 돌리면 waiting 검사를 우회한다
    if (!r || (waiting.has(tc_id) && r.kind !== 'panel')) bad.push(tc_id);
  }
  return bad;
}

// TC ID → 새 비고 값(바꿀 것만). 패널·틀린 값·기다리는 TC 는 손대지 않는다.
function plan(spec) {
  const { list, cover, panel, waiting } = load(spec);
  const out = new Map();
  for (const { tc_id } of list) {
    if (waiting.has(tc_id)) continue;
    const r = parse(cover[tc_id], panel);
    if (r && r.kind !== 'panel') out.set(tc_id, r.value);
  }
  return out;
}

function summarize(changes, keep) {
  const c = { 서버: 0, 클라: 0, 둘다: 0, 비움: 0 };
  for (const v of changes.values()) {
    if (v === TEAM[2]) c.둘다++; else if (v === TEAM[0]) c.서버++; else if (v === TEAM[1]) c.클라++; else c.비움++;
  }
  return `reclass 서버 ${c.서버} · 클라 ${c.클라} · 둘다 ${c.둘다} · 비움 ${c.비움} · 유지 ${keep}`;
}

function colLetter(i) { let s = ''; i += 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }

async function apply(spec, sheetId, tab, dry) {
  const changes = plan(spec);
  const total = load(spec).list.length;
  if (!changes.size) return { changes, written: 0, line: summarize(changes, total) };
  const { google } = require('googleapis');
  const { getAuthClient } = require(path.resolve(__dirname, '../../scripts/util/google_auth'));
  const sheets = google.sheets({ version: 'v4', auth: await getAuthClient() });
  const got = await sheets.spreadsheets.values.get({ spreadsheetId: sheetId, range: `${tab}!A1:Z` });
  const rows = got.data.values || [];
  const head = rows[0] || [];
  const idC = Math.max(0, head.indexOf('TC ID'));
  const noteC = head.indexOf('비고');
  if (noteC < 0) throw new Error(`탭 "${tab}" 머리줄에 「비고」 열이 없다`);
  const L = colLetter(noteC);
  const data = [];
  for (let i = 1; i < rows.length; i++) {
    const id = String((rows[i] || [])[idC] || '').trim();
    if (!changes.has(id)) continue;
    if (!isFlag((rows[i] || [])[noteC])) continue; // 사람이 이미 고친 칸은 둔다
    data.push({ range: `${tab}!${L}${i + 1}`, values: [[changes.get(id)]] });
  }
  if (data.length && !dry) {
    await sheets.spreadsheets.values.batchUpdate({ spreadsheetId: sheetId, requestBody: { valueInputOption: 'RAW', data } });
    const f = finalTable(spec);
    if (f) {
      for (const r of f.rows) if (Array.isArray(r) && changes.has(String(r[f.idI])) && isFlag(r[f.noteI])) r[f.noteI] = changes.get(String(r[f.idI]));
      fs.writeFileSync(f.p, JSON.stringify(f.t, null, 1));
    }
  }
  return { changes, written: data.length, line: summarize(changes, total - changes.size) };
}

module.exports = { extract, check, plan, parse, TEAM };

if (require.main === module) {
  const [cmd, spec, ...rest] = process.argv.slice(2);
  const opt = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
  (async () => {
    if (!spec) throw new Error('사용법: note_reclass.js extract|check|apply <SPEC> [--sheet-id ID --tab TAB --dry]');
    if (cmd === 'extract') {
      const list = extract(spec);
      fs.writeFileSync(path.join(spec, '_note_tcs.json'), JSON.stringify({ '업무확인TC': list }, null, 1));
      process.stdout.write(`flagged ${list.length}\n`);
    } else if (cmd === 'check') {
      const bad = check(spec);
      for (const id of bad) process.stdout.write(`unassigned ${id}\n`);
      process.exit(bad.length ? 3 : 0);
    } else if (cmd === 'apply') {
      const sheetId = opt('--sheet-id'), tab = opt('--tab');
      if (!sheetId || !tab) throw new Error('apply 에는 --sheet-id 와 --tab 이 필요하다');
      const r = await apply(spec, sheetId, tab, rest.includes('--dry'));
      process.stdout.write(`${r.line} · 시트 기재 ${r.written}칸${rest.includes('--dry') ? ' (dry)' : ''}\n`);
    } else throw new Error('알 수 없는 서브커맨드: ' + cmd);
  })().catch((e) => { process.stderr.write(`note_reclass: ${e.message}\n`); process.exit(1); });
}
