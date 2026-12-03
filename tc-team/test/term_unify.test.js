'use strict';
// 용어 통일(2026-12-02): 「기획 확인 필요」→「업무 확인사항」. 읽는 쪽은 새 글자·옛 글자 둘 다 받는다.
// 양성 표본(옛 글자·새 글자 각각) + 음성 표본(엉뚱한 값은 여전히 막힘).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { checkContent } = require('../lib/content_gate');
const wt = require('../lib/waiting_tcs');
const { noteKind } = require('../../tc-team-ai/lib/tc_rows');
const V = require('../../scripts/util/validate_tc_rows');
const { computeItems } = require('../scripts/confidence/confidence_core.js');

let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; console.log('  PASS ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + ' — ' + e.message); } }
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'term-'));
const W = (p, o) => fs.writeFileSync(p, typeof o === 'string' ? o : JSON.stringify(o), 'utf8');
const R = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const node = (a) => spawnSync(process.execPath, a, { encoding: 'utf8' });
const OLD = '기획 확인 필요', NEW = '업무 확인사항';
const LIB = path.join(__dirname, '..', 'lib');
const UTIL = path.join(__dirname, '..', '..', 'scripts', 'util');

console.log('term_unify 테스트 (기획 확인 필요 → 업무 확인사항 · 둘 다 읽는다)');

const row = (j, f) => ['001', '대', '중', '소', '예외', f || '버튼을 누르면 창이 열리는지 확인', 'PC', '미진행', '미진행', j];
for (const [lab, v] of [['새', NEW], ['옛', OLD]]) {
  t(`content_gate: J=${lab} 값은 화이트리스트 통과`, () => {
    assert.strictEqual(checkContent([row(v)]).violations.filter(x => x.type === 'j_whitelist').length, 0);
  });
  t(`content_gate: 위임표현 + J=${lab} 값이면 차단이 아니라 경고`, () => {
    const r = checkContent([row(v, '스펙대로 동작하는지 확인')]);
    assert.strictEqual(r.violations.filter(x => x.type === 'delegation_unflagged').length, 0);
    assert.strictEqual(r.warnings.filter(x => x.type === 'delegation_flagged').length, 1);
  });
  t(`validate_tc_rows: isJAllowed(${lab})`, () => assert.ok(V.isJAllowed(v)));
  t(`tc-team-ai noteKind(${lab}) = blocked`, () => assert.strictEqual(noteKind({ note: v }), 'blocked'));
}
t('음성: 엉뚱한 J 값은 여전히 차단', () => {
  assert.strictEqual(checkContent([row('업무 확인')]).violations.filter(x => x.type === 'j_whitelist').length, 1);
  assert.ok(!V.isJAllowed('기획 확인'));
});

// waiting_tcs
const H = ['TC ID', '대분류', '중분류', '소분류', '검증단계', '재현 스탭', '플랫폼', 'PC 결과', '모바일 결과', '비고'];
for (const [lab, v] of [['새', NEW], ['옛', OLD]]) {
  t(`waiting_tcs.extract: 비고 ${lab} 값 + 대기 문구를 뽑는다`, () => {
    const d = tmp();
    W(path.join(d, 'tcteam_tc_final.json'), { headers: H, rows: [['031', '', '', '', '예외', '확정 정책과 일치하는지 확인', 'PC', '', '', v], ['032', '', '', '', '예외', '확정 정책과 일치하는지 확인', 'PC', '', '', '']] });
    assert.deepStrictEqual(wt.extract(d).map(x => x.tc_id), ['031']);
  });
}

// crossref_delta_collect — fixplan / final
for (const [lab, v] of [['새', NEW], ['옛', OLD]]) {
  t(`crossref_delta_collect fixplan: after=${lab} 값 패치를 신규 질의로 수집`, () => {
    const d = tmp();
    W(path.join(d, 'fix_plan.json'), { patches: [{ op: 'edit_cell', tc_id: '001', before: '', after: v, reason: '근거 없음' }, { op: 'edit_cell', tc_id: '002', before: '', after: '추후 구현', reason: 'x' }] });
    W(path.join(d, 'brain_crossref.json'), { items: [] });
    const out = path.join(d, 'in.json');
    const r = node([path.join(LIB, 'crossref_delta_collect.js'), '--work', d, '--mode', 'fixplan', '--out', out]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(R(out).items.length, 1);
  });
  t(`crossref_delta_collect final: 최종 TC 비고=${lab} 값 행을 수집`, () => {
    const d = tmp();
    W(path.join(d, 'tcteam_tc_final.json'), { headers: H, rows: [['001', '리스트', '진입', '화면', '예외', '잠긴 던전 진입 시 선택 여부 확인', 'PC', '미진행', '미진행', v]] });
    const out = path.join(d, 'in.json');
    const r = node([path.join(LIB, 'crossref_delta_collect.js'), '--work', d, '--mode', 'final', '--out', out]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(R(out).items.length, 1);
  });
}
t('crossref_delta_collect: 옛 값→새 값 교체(둘 다 대상)는 신규 질의가 아니다', () => {
  const d = tmp();
  W(path.join(d, 'fix_plan.json'), { patches: [{ op: 'edit_cell', tc_id: '001', before: OLD, after: NEW, reason: 'x' }] });
  W(path.join(d, 'brain_crossref.json'), { items: [] });
  const out = path.join(d, 'in.json');
  const r = node([path.join(LIB, 'crossref_delta_collect.js'), '--work', d, '--mode', 'fixplan', '--out', out]);
  assert.strictEqual(r.status, 4, '수집 0건 종료코드(4)가 아님: ' + r.status + r.stderr); // 0건=4 (스크립트 규약)
});

// confidence R1 — 설계서 [J:] 태그
t('confidence R1: [J:업무 확인사항] 태그도 [J:기획확인] 처럼 R1 발화', () => {
  const fx = path.join(__dirname, 'fixtures', 'confidence');
  const d = tmp();
  for (const f of fs.readdirSync(fx)) fs.copyFileSync(path.join(fx, f), path.join(d, f));
  const base = fs.readFileSync(path.join(d, 'tc_design.md'), 'utf8');
  assert.ok(base.includes('[J:기획확인]'));
  const r1 = (dir) => computeItems(dir).items.filter(i => i.reasons.some(x => x.id === 'R1')).length;
  const before = r1(d);
  assert.ok(before >= 1);
  W(path.join(d, 'tc_design.md'), base.replace('[J:기획확인]', '[J:업무 확인사항]'));
  assert.strictEqual(r1(d), before);
});

// crossref_annotate — 옛 제목 블록도 찾아 교체(멱등)
t('crossref_annotate: 새 제목으로 주입, 옛 제목 블록은 한 블록으로 교체(중복 없음)', () => {
  const d = tmp();
  const cross = path.join(d, 'c.json'); const design = path.join(d, 'tc_design.md');
  W(cross, { items: [{ item: '쿠폰 한도', branch: 'locate', source: 'Coupon.xlsx', location: 'A1' }] });
  W(design, '# 설계\n\n## 업무 확인사항\n\n| 항목 |\n|---|\n| 쿠폰 한도 |\n');
  assert.strictEqual(node([path.join(UTIL, 'crossref_annotate.js'), cross, design]).status, 0);
  let t1 = fs.readFileSync(design, 'utf8');
  assert.ok(t1.includes('## 업무 확인사항 (MYGAME 대조) <!-- crossref-annotate -->'));
  // 옛 제목으로 만든 블록 + 뒤에 다른 절
  W(design, '# 설계\n\n## 기획 확인 필요 항목 (MYGAME 대조) <!-- crossref-annotate -->\n\n- **옛** → 확인 위치: 옛\n\n## 다음 절\n본문\n');
  assert.strictEqual(node([path.join(UTIL, 'crossref_annotate.js'), cross, design]).status, 0);
  t1 = fs.readFileSync(design, 'utf8');
  assert.strictEqual((t1.match(/crossref-annotate -->/g) || []).length, 1);
  assert.ok(t1.includes('## 업무 확인사항 (MYGAME 대조)') && !t1.includes('기획 확인 필요 항목') && t1.includes('## 다음 절'));
});

// 2026-12-03 「전부 바꿈」: _labels.json 키 업무확인(옛 기획확인)
const Q = '[값 미정] 한도가 몇 개인가?\n값이 없어 판정할 수 없다';
for (const [lab, key] of [['새', '업무확인'], ['옛', '기획확인']]) {
  t(`_labels ${lab} 키: validate_labels 가 새 키와 같은 결과`, () => {
    const d = tmp();
    const run = (k) => { const p = path.join(d, k + '.json'); W(p, { [k]: [Q] }); return node([path.join(UTIL, 'validate_labels.js'), p]); };
    const r = run(key);
    assert.ok(!r.stdout.includes('구조 불량'), r.stdout);
    assert.strictEqual(r.status, run('업무확인').status);
  });
  t(`_labels ${lab} 키: chain_helpers labels 검증 통과`, () => {
    const d = tmp(); const p = path.join(d, '_labels.json'); W(p, { [key]: [Q] });
    const r = node([path.join(__dirname, '..', 'scripts', 'chain_helpers.js'), 'validate-json', p, 'labels']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  });
  t(`_labels ${lab} 키: waiting_tcs.check 가 패널 번호를 센다`, () => {
    const d = tmp();
    W(path.join(d, '_waiting_tcs.json'), { '기다리는TC': [{ tc_id: '031' }] });
    W(path.join(d, '_waiting_cover.json'), { '덮음': { '031': '패널 1' } });
    W(path.join(d, '_labels.json'), { [key]: [Q] });
    assert.deepStrictEqual(wt.check(d), []);
  });
  t(`_labels ${lab} 키: crossref_delta_collect final 이 패널 질문을 수집`, () => {
    const d = tmp();
    W(path.join(d, 'tcteam_tc_final.json'), { headers: H, rows: [] });
    W(path.join(d, '_labels.json'), { [key]: [Q] });
    const out = path.join(d, 'in.json');
    const r = node([path.join(LIB, 'crossref_delta_collect.js'), '--work', d, '--mode', 'final', '--out', out]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(R(out).items.length, 1);
  });
  t(`_labels ${lab} 키: crossref_labels_annotate 가 같은 키에 되쓴다`, () => {
    const d = tmp(); const l = path.join(d, '_labels.json'); const c = path.join(d, 'brain_crossref.json');
    W(l, { [key]: [Q] }); W(c, { items: [] });
    const r = node([path.join(LIB, 'crossref_labels_annotate.js'), l, c]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(Object.keys(R(l)), [key]);
    assert.strictEqual(R(l)[key].length, 1);
  });
}

console.log(`\n결과: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
