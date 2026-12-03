'use strict';
// note_reclass.js — 패널에서 뺀 질문의 TC 비고를 팀 문의·빈칸으로 (2026-12-03 기능AI_시스템_개선 실측)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const nr = require('../lib/note_reclass');
let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; } catch (e) { fail++; console.error('FAIL ' + name + ': ' + e.stack); } }

const H = ['TC ID', '대분류', '중분류', '소분류', '검증단계', '재현 스탭', '플랫폼', 'PC 결과', '모바일 결과', '비고'];
const row = (id, step, note) => [id, '정예', '', '', '예외', step, 'PC', '미진행', 'N/A', note];
function spec(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'notereclass-'));
  for (const [f, v] of Object.entries(files)) fs.writeFileSync(path.join(d, f), JSON.stringify(v));
  return d;
}
const FINAL = { headers: H, rows: [
  row('073', '61분에서 충전석을 쓰면 충전 시간이 120분 이하인지 확인', '업무 확인사항'),
  row('091', '충전 직후 클라이언트를 종료한 뒤 재접속하면 남은 시간이 유지되는지 확인', '업무 확인사항'),
  row('107', '단말 시계를 바꾸면 HUD 가 서버 경과 시간대로 표시되는지 확인', '기획 확인 필요'),
  row('110', '입장하면 HUD 가 보이는지 확인', ''),
  row('143', '데이터 반영 후 확인', '추후 구현'),
] };
const LABELS = { '업무확인': ['[규칙 없음] 상한 초과 충전은 막히나요?\n이유'] };

t('extract — 비고 「업무 확인사항」(옛 「기획 확인 필요」 포함)만 뽑는다', () => {
  assert.deepStrictEqual(nr.extract(spec({ 'tcteam_tc_final.json': FINAL })).map(x => x.tc_id), ['073', '091', '107']);
});
t('check — 덮개가 없으면 전부 걸린다(양성 표본)', () => {
  const d = spec({ 'tcteam_tc_final.json': FINAL, '_labels.json': LABELS });
  fs.writeFileSync(path.join(d, '_note_tcs.json'), JSON.stringify({ '업무확인TC': nr.extract(d) }));
  assert.deepStrictEqual(nr.check(d), ['073', '091', '107']);
});
t('check — 패널 범위 밖·근거 없는 「없음」·화이트리스트 밖 값은 덮개가 아니다', () => {
  const d = spec({ '_note_tcs.json': { '업무확인TC': [{ tc_id: '073' }, { tc_id: '091' }, { tc_id: '107' }] }, '_labels.json': LABELS,
    '_note_cover.json': { '비고': { '073': '패널 2', '091': '없음', '107': '서버팀 확인' } } });
  assert.deepStrictEqual(nr.check(d), ['073', '091', '107']);
});
t('check — 기다리는 TC 는 「패널 N」만 된다(팀·없음으로 waiting 검사를 우회 못 함)', () => {
  const d = spec({ '_note_tcs.json': { '업무확인TC': [{ tc_id: '091' }] }, '_labels.json': LABELS,
    '_waiting_tcs.json': { '기다리는TC': [{ tc_id: '091' }] }, '_note_cover.json': { '비고': { '091': '서버팀 문의 필요' } } });
  assert.deepStrictEqual(nr.check(d), ['091']);
});
t('check·plan — 정상 덮개: 패널은 유지, 팀은 그 값, 없음은 빈칸', () => {
  const d = spec({ '_note_tcs.json': { '업무확인TC': [{ tc_id: '073' }, { tc_id: '091' }, { tc_id: '107' }] }, '_labels.json': LABELS,
    '_note_cover.json': { '비고': { '073': '패널 1', '091': '서버팀 문의 필요', '107': '없음: 단말 시계 변경 뒤 실제 표시를 기록하면 된다' } } });
  assert.deepStrictEqual(nr.check(d), []);
  assert.deepStrictEqual([...nr.plan(d).entries()], [['091', '서버팀 문의 필요'], ['107', '']]);
});
t('check·plan — 「답 있음: 근거」 는 「없음」과 같다(빈칸) · 근거 없는 「답 있음」은 틀림', () => {
  const d = spec({ '_note_tcs.json': { '업무확인TC': [{ tc_id: '052' }, { tc_id: '053' }] }, '_labels.json': LABELS,
    '_note_cover.json': { '비고': { '052': '답 있음: confluence_raw.md §2-2 — 노출 순서가 적혀 있다', '053': '답 있음' } } });
  assert.deepStrictEqual(nr.check(d), ['053']);
  assert.deepStrictEqual([...nr.plan(d).entries()], [['052', '']]);
});
t('plan — 두 팀 값도 화이트리스트 그대로 받는다', () => {
  const d = spec({ '_note_tcs.json': { '업무확인TC': [{ tc_id: '091' }] }, '_labels.json': LABELS,
    '_note_cover.json': { '비고': { '091': '서버팀 문의 필요, 클라팀 문의 필요' } } });
  assert.deepStrictEqual([...nr.plan(d).entries()], [['091', '서버팀 문의 필요, 클라팀 문의 필요']]);
});
t('plan — 덮개 파일이 없으면 아무것도 안 바꾼다(fail-closed)', () => {
  const d = spec({ '_note_tcs.json': { '업무확인TC': [{ tc_id: '091' }] }, '_labels.json': LABELS });
  assert.strictEqual(nr.plan(d).size, 0);
});
t('배선 — finalize.sh 가 extract(5a 앞)·check·apply(5b 뒤) 를 부른다', () => {
  const f = fs.readFileSync(path.join(__dirname, '../scripts/finalize.sh'), 'utf8');
  const i = [f.indexOf('note_reclass.js" extract'), f.indexOf('note_reclass.js" check'), f.indexOf('apply_labeling.js'), f.indexOf('note_reclass.js" apply')];
  assert.ok(i.every(x => x > 0), '호출 누락: ' + i);
  assert.ok(i[0] < i[1] && i[1] < i[2] && i[2] < i[3], '순서가 틀렸다: ' + i);
  assert.ok(f.includes('_note_cover.json'), '5a 지시에 덮개 파일이 없다');
});

console.log(`결과: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
