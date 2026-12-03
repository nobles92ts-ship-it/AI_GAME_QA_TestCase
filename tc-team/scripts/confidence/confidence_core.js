/**
 * confidence_core.js — TC별 확신도 산출 (결정론, LLM 호출 0회)
 *
 * tc-team 산출물만 읽어 소분류/TC별 확신도를 감점 계산한다.
 * 소비자(시트 스탬핑 confidence_apply.js · HTML 리포트 confidence_report.js)는
 * 이 모듈을 require 한다. 산식은 여기 한 곳(SSoT).
 *
 * 신호 출처 (판단은 S1~S2에서 이미 끝나 있고, 여기는 집계만):
 *   R1·R2·R6·R7 ← tc_design.md (S1 설계·검수)
 *   R3·R4       ← brain_crossref.json (S1 대조)
 *   R5          ← coverage_gaps.json (S2 결정론 게이트)
 *
 * ⚠ 적대 리뷰 반영 (2026-07-29):
 *   - 도메인 스톱워드 하드코딩 금지 → 리프 과반 등장 토큰 자동 도출
 *   - R7 보너스는 감점 0일 때만 (축이 다른 감점을 상쇄 금지)
 */
const fs = require('fs');
const path = require('path');
// 트리 줄 모양(대·중·소분류/항목)은 validate_tc_rows.js 와 **같은 계약**을 쓴다 — 2026-08-16 실사고.
// 여기만 `^\s+`·`^\s{2,}` 로 들여쓰기를 요구하던 시절, 설계기가 들여쓰기 없이 트리를 내자
// convert·merge·S4 는 통과하고 확신도만 leaves=[] 로 조용히 죽었다. 계약은 한 벌만 존재한다.
const { DESIGN_TREE_RE, classifyDesignLine, splitLeafMarkers } = require(path.resolve(__dirname, '../../../scripts/util/design_tree_lines'));

// ── 점수 모델 (튜닝 노브) ───────────────────────────────────────────────
// penalty = 감점(음수는 보너스) / per = 2건째부터 건당 추가 감점 / cap = 스케일링 상한.
//   실효 감점 = per 없으면 penalty 고정, 있으면 min(penalty + per × (건수-1), cap).
// 값을 바꾸면 test/confidence.test.js 의 기대표가 깨진다 — 그게 이 표의 안전장치다.
const RULES = [
  { id: 'R1', label: '업무 확인사항 (미결 질의)', penalty: 45 },
  // R2 — 2026-09-11 배지로 강등(점수 0, 표시 전용 — 오너 결정). 감점을 먹이던 시절의 문제:
  //   R2 는 기획서 그림 수가 아니라 **설계기가 마커를 달았는가**만 본다(r(마커,발화)=0.845 vs r(이미지,발화)=0.197).
  //   같은 Confluence 402948225 를 두 번 돌리자 R2 발화가 80%↔0% 로 뒤집혔고(D 39.6%↔8.4%), 기능A은
  //   마커가 거의 전 화면에 걸려 전 TC 가 −20 을 먹었다. 재현되지 않는 축은 점수에서 뺀다.
  //   대가(sweep 실측): 해상도 59→46 · 등급 이동 1,635건 · D 11.2%→6.5%. 되살리려면 penalty 만 올리면 된다(sweep 변형 있음).
  { id: 'R2', label: '이미지 참조 필요 — 표시 전용', penalty: 0 },
  { id: 'R3', label: '외부 의존 미해소 (crossref keep)', penalty: 25, per: 8, cap: 45 },
  { id: 'R4', label: '외부 의존 위치만 확인 (crossref locate)', penalty: 12, per: 5, cap: 25 },
  { id: 'R5', label: '커버리지 floor 미달 (gap)', penalty: 15, per: 15, cap: 30 },
  { id: 'R6', label: '기획서 앵커 얕음 (1단계 섹션)', penalty: 18 },
  { id: 'R7', label: '설계기법 대응 (ST/DT/BVA) — 표시 전용', penalty: 0 },
];

// 감점 이외의 판정 기준.
const TUNING = {
  bands: { A: 85, B: 70, C: 50 },      // 등급 하한 (미만은 D)
  itemXrefHaystack: 'text',            // 항목 R3/R4 매칭 말뭉치. 'text+leaf'=소분류명까지 포함(누출)
  itemXrefMinTokens: 1,                // 항목 매칭 최소 비식별자 토큰 수.
                                       //   소분류는 2 고정 — 말뭉치가 화면 전체라 넓어 오탐이 쉽다.
                                       //   항목은 문장 하나뿐이라 1 로 둔다(2로 올리면 실측 529건이 일괄 승격).
  groundThreshold: 0.7,                // 원문 직접 근거 판정선 — TC 내용어가 원문 한 칸에 이 비율 이상 들어 있으면
                                       //   근거 있음 → R2·R3 를 참고(감점 0)로 돌린다. 1.01 이면 대조를 끈다(구 방식).
                                       //   (2026-09-11 실측: 0.7 에서 대조군 R1 근거율 6% vs 전체 21% — 아래 groundOf 주석)
  groundMinTokens: 3,                  // 내용어가 이보다 적은 TC 는 판정하지 않는다(짧은 문장은 우연 일치가 쉽다)
  sentenceOwnOnly: true,               // 문장형 미정 항목(…는지 확인)은 «자기 TC» 에만 붙인다 — isSentenceTerm 주석
  sentenceOwnThreshold: 0.7,           //   자기 TC = 용어의 내용어가 TC 본문에 이 비율 이상 (원문 근거 대조와 같은 기준)
  excludeS7Delta: true,                // S7 델타 대조 항목(origin:"S7")은 R3/R4 입력에서 뺀다. S7 병합은 FINAL-0 뒤(FINAL-5 안)라
                                       //   정규 런은 원래 못 보는데, 재실행(갱신기 --only 0 등)만 보고 D 로 포화시켰다.
                                       //   false 면 구 방식(병합본 전량). (2026-09-28 실측 — next_run_verify §9-2)
};

/** 규칙 n건의 실효 감점(양수). 보너스·비스케일 규칙은 건수와 무관. */
function penaltyOf(rules, id, n = 1) {
  const r = rules.find((x) => x.id === id);
  if (!r) return 0;
  if (r.penalty < 0 || !r.per) return r.penalty;
  return Math.min(r.penalty + r.per * (Math.max(1, n) - 1), r.cap != null ? r.cap : Infinity);
}

/**
 * 외부 의존(crossref) 감점 — keep 과 locate 를 **각각** 기록하되 총량은 함께 본다.
 *
 * 첫 미해소가 기준 감점을 정하고, 나머지는 분기별 증분으로 붙는다.
 * ⚠ keep 이 이미 기준을 물었으면 locate 는 기준(12)을 다시 물지 않는다 — 단순 합산하면
 *   keep1+locate1(-37) 이 keep2(-33) 보다 나빠져 **"위치라도 찾은 쪽이 아예 못 찾은 쪽보다
 *   나쁨"** 이라는 역전이 생긴다. locate 는 keep 보다 진전된 상태이므로 그럴 수 없다.
 * 합계는 R3 상한으로 클램프 — 외부 의존 감점 총량의 천장.
 *
 * (2026-07-31 이전에는 `keep 있으면 R3, 아니면 R4` 배타 분기라 keep 이 하나라도 있으면
 *  locate 가 통째로 무시됐다. keep1 과 keep1+locate5 가 동점 = 5건이 점수에 안 보임.)
 */
function xrefPenalty(rules, nKeep, nLoc) {
  const r3 = nKeep ? penaltyOf(rules, 'R3', nKeep) : 0;
  const incr = (rules.find((x) => x.id === 'R4') || {}).per || 0;
  let r4 = nLoc ? (nKeep ? incr * nLoc : penaltyOf(rules, 'R4', nLoc)) : 0;
  const ceil = (rules.find((x) => x.id === 'R3') || {}).cap;
  if (ceil != null && r3 + r4 > ceil) r4 = Math.max(0, ceil - r3);
  return { r3, r4 };
}

/** 호출자 오버라이드를 기본 모델 위에 얕게 병합 (원본 상수는 불변). */
function resolve(override) {
  const o = override || {};
  return {
    rules: RULES.map((r) => ({ ...r, ...((o.rules || {})[r.id] || {}) })),
    tuning: { ...TUNING, ...o, bands: { ...TUNING.bands, ...(o.bands || {}) } },
  };
}

const gradeOf = (score, bands) => (score >= bands.A ? 'A' : score >= bands.B ? 'B' : score >= bands.C ? 'C' : 'D');

// 범용 조사·서술 명사 — 기능 무관 공통 스톱워드 (도메인 단어는 넣지 않는다)
const STOP_BASE = new Set(['화면', '정보', '출력', '확인', '상태', '대상', '참조',
  '여부', '존재', '규칙', '목록', '개수', '동작', '상세', '버튼', '메뉴', '시트', '표기', '순서',
  '입력', '가능', '노출', '보기', '적용', '기능', '항목', '사용', '표시', '시스템']);

const isIdent = (w) => /[A-Za-z]/.test(w);
// 섹션 표기 정규화 — 설계기가 `§2-3` 처럼 § 를 붙여 내는 런이 45%다(2026-09-10 실측: 5,405건 중 2,454).
// 벗겨 두지 않으면 메모가 `§§2-3` 이 되고, `Number('§2')`=NaN 이라 앵커 정렬도 조용히 무효가 된다.
// ⚠ 표시·정렬에만 쓴다. R6 의 깊이 판정(`src.split('-').length`)은 § 가 붙어도 값이 같아
//   건드릴 이유가 없고, 건드리면 점수가 움직인다.
const bareSec = (s) => String(s).replace(/^[\s§]+/, '');
const secDepth = (s) => bareSec(s).split('-').length;
// 언더스코어 처리 (2026-07-30): 대조 에이전트가 용어를 `전투_처치_판정_시스템` 처럼 쓰는 런이 있다.
// `_` 를 구분자에 안 넣으면 토큰 1개가 되어 어디에도 매칭되지 않고 **감점이 조용히 0** 이 된다
// (실측: 1챕터 R3/R4 발화 26.2% → 0%, A 등급 73.8% → 96%). 그렇다고 무조건 쪼개면
// `WBP_BossEncounterIntro`·`MonsterNameUI_Open` 같은 실제 식별자가 깨지고, 조각난 `UI` 가
// 'Sample_UI_Title' 에 오매칭되는 과거 함정이 되살아난다. → **한글이 섞인 토큰만** 쪼갠다
// (`기대결과_UI문구_토스트` 처럼 영문이 끼어도 한글 구문이면 쪼개야 하므로 isIdent 기준은 부족).
const splitUnderscore = (w) => (w.includes('_') && /[가-힣]/.test(w) ? w.split('_') : [w]);
const rawTokens = (t) => String(t).split(/[（(]/)[0].replace(/[=<>'"[\]]/g, ' ').split(/[\s/·,]+/)
  .flatMap(splitUnderscore)
  .map((w) => w.trim()).filter((w) => w.length >= 2 && !/^(True|False)$/i.test(w));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 영문 식별자는 단어 경계 매칭 — 'UI'가 'Sample_UI_Title' 부분문자열에 오매칭되는 것 방지.
// 한글은 조사가 붙어(팝업/팝업이) 경계 개념이 없으므로 부분 포함 유지.
const matchTok = (hay, w) => {
  const lw = w.toLowerCase();
  return isIdent(w) ? new RegExp('(^|[^a-z0-9_])' + escRe(lw) + '([^a-z0-9_]|$)').test(hay) : hay.includes(lw);
};

/** 리프 말뭉치에서 과반 등장 토큰 = 그 기능의 범용어 (예: '훈장') — 자동 스톱워드 */
function buildStop(leaves) {
  const df = {};
  leaves.forEach((lf) => {
    const toks = new Set(rawTokens(lf.name + ' ' + lf.mid + ' ' + lf.major + ' ' + lf.items.map((x) => x.text).join(' ')));
    toks.forEach((t) => { df[t] = (df[t] || 0) + 1; });
  });
  const auto = Object.entries(df).filter(([, c]) => c > leaves.length * 0.5).map(([t]) => t);
  return { stop: new Set([...STOP_BASE, ...auto]), auto };
}

function compute(SPEC, override) {
  const { rules, tuning } = resolve(override);
  const pen = (id, n) => penaltyOf(rules, id, n);
  const read = (f) => fs.readFileSync(path.join(SPEC, f), 'utf8');
  // 설계서만 필수. 나머지는 선택 — crossref_brain=off 환경에서는 brain_crossref.json 자체가
  // 생성되지 않는다(run_pipeline_s1only.sh 가 스킵 시 삭제). 없으면 해당 규칙만 쉬고 나머지는 채점한다.
  const readJson = (f, dflt) => {
    try { return JSON.parse(read(f)); } catch (e) { if (e.code === 'ENOENT') return dflt; throw e; }
  };

  const L = read('tc_design.md').split('\n');
  const gaps = readJson('coverage_gaps.json', {});
  const crossref = readJson('brain_crossref.json', { items: [] });
  const candidates = readJson('candidates.json', null);
  const skeleton = readJson('tc_skeleton.json', null);

  const sectionSlice = (title, endRe = /^##\s/) => {
    const hit = title instanceof RegExp ? (l) => title.test(l.trim()) : (l) => l.trim() === title;
    const s = L.findIndex(hit);
    if (s < 0) return [];
    const e = L.findIndex((l, i) => i > s + 2 && endRe.test(l));
    return L.slice(s + 1, e > 0 ? e : L.length);
  };

  // 1) 분류 그룹핑 트리 → 소분류별 마커·검증항목
  const tree = sectionSlice(DESIGN_TREE_RE.section);
  // 트리 첫 줄의 절대 행번호(1-based). coverage_gaps 의 nearest_design.line 과 같은 좌표계라
  // 소분류의 행 범위를 만들어 두면 gap 을 위치로 되짚을 수 있다 (§4 매핑).
  const treeStart = L.findIndex((l) => DESIGN_TREE_RE.section.test(l.trim())) + 2;
  const leaves = [];
  let curMajor = '', curMid = '', cur = null;
  for (let ti = 0; ti < tree.length; ti++) {
    const line = tree[ti];
    const c = classifyDesignLine(line);
    if (c.kind === 'major') { curMajor = c.name; continue; }
    if (c.kind === 'mid') { curMid = c.name; continue; }
    if (c.kind === 'leaf') {
      const { name, markers } = splitLeafMarkers(c.body);
      cur = {
        major: curMajor, mid: curMid, name,
        line: treeStart + ti, endLine: treeStart + ti,
        risk: (markers.find((m) => /HIGH|MEDIUM|LOW/.test(m)) || '[MEDIUM]').replace(/[[\]]/g, ''),
        needImage: markers.some((m) => m.includes('이미지 참조 필요')),
        items: [],
      };
      leaves.push(cur);
      continue;
    }
    if (c.kind === 'item' && cur) {
      cur.endLine = treeStart + ti;
      cur.items.push({
        stage: c.stage, no: c.seq, text: c.body.replace(/\s*\[J:[^\]]+\]/g, '').trim(),
        jTag: (c.body.match(/\[J:([^\]]+)\]/) || [])[1] || null,
      });
    }
  }

  const { stop, auto: autoStop } = buildStop(leaves);
  const tokenize = (t) => rawTokens(t).filter((w) => !stop.has(w));

  // 2) 검증단계 사전 배분표 → 소분류별 비고
  const allocByLeaf = {};
  sectionSlice('## 검증단계 사전 배분표')
    .filter((l) => /^\|/.test(l) && !/^\|\s*-+/.test(l) && !/대분류/.test(l))
    .map((l) => l.split('|').map((s) => s.trim()).filter((_, i) => i > 0))
    .forEach((r) => { if (r[2]) allocByLeaf[r[2]] = { risk: r[3], note: r[8] || '' }; });

  // 3) 커버리지 매핑 → 기획서 섹션 앵커
  const cmRows = sectionSlice(/^## 커버리지 매핑표?$/)
    .filter((l) => /^\|\s*\d+\s*\|/.test(l))
    .map((l) => l.split('|').map((s) => s.trim()).filter((_, i) => i > 0))
    .map((r) => ({ item: r[1], src: r[2], point: r[3], keywords: (r[4] || '').split(',').map((s) => s.trim()).filter(Boolean), risk: r[5], promo: r[6] || '' }));

  // 4) coverage_gaps subcat(영문키) ↔ 소분류(한글)
  // ⚠ 2026-09-08 수리 — 예전에는 "배분표와 동일 순서"로 보고 **배열 위치**로 이었다(keys[i] → leaves[i]).
  //   설계는 분석의 소분류를 자유롭게 병합·재배열하므로(장비 비교: 영문키 19 → 설계 리프 10) 그 전제가
  //   성립하지 않는다. 전 스펙 실측: gap 보유 소분류 166건 중 **76건이 남의 소분류에 붙어 있었다**
  //   (월드맵 `quest_reward` → '목표 영역', `fav_remove` → '즐겨찾기 등록'처럼 한 칸씩 밀린 형태).
  //   R5 감점이 통째로 엉뚱한 화면에 얹히고, 정작 구멍 난 화면은 만점으로 남는다.
  //   → ⓐ candidates.json 의 선언된 이름(key→name)으로 **정확 토큰** 매칭(부분일치 금지 —
  //        '진입'이 '진입점'에 붙어 옆 소분류를 물어오는 것을 막는다)
  //     ⓑ 안 잡히면 gap 자신의 nearest_design 행이 속한 소분류로 다수결(게이트가 이미 계산한 근접도)
  //     ⓒ 둘 다 없으면 **붙이지 않는다.** 위치로 추측하느니 R5 를 쉬게 둔다.
  const keyToLeaf = {};
  const subMeta = {};
  ((candidates && candidates.subcats) || []).forEach((s) => { if (s && s.key) subMeta[s.key] = s; });
  const leafByLine = (n) => (leaves.find((l) => n >= l.line && n <= l.endLine) || {}).name || null;
  const votes = {};
  (gaps.gaps || []).forEach((g) => {
    const n = g.nearest_design && g.nearest_design.line ? leafByLine(g.nearest_design.line) : null;
    if (n) (votes[g.subcat] = votes[g.subcat] || {})[n] = (votes[g.subcat][n] || 0) + 1;
  });
  [...new Set((gaps.gaps || []).map((g) => g.subcat))].forEach((k) => {
    const m = subMeta[k];
    const want = new Set(m ? tokenize(m.name).map((w) => w.toLowerCase()) : []);
    if (want.size) {
      const pool = leaves.filter((l) => (!m.cat2 || l.mid === m.cat2) && (!m.cat1 || l.major === m.cat1));
      const rank = (pool.length ? pool : leaves)
        .map((l) => ({ name: l.name, n: tokenize(l.name).filter((w) => want.has(w.toLowerCase())).length }))
        .filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
      if (rank.length && (rank.length === 1 || rank[0].n > rank[1].n)) { keyToLeaf[k] = rank[0].name; return; }
    }
    const v = votes[k];
    if (v) keyToLeaf[k] = Object.entries(v).sort((a, b) => b[1] - a[1])[0][0];
  });
  const gapUnmapped = [...new Set((gaps.gaps || []).map((g) => g.subcat))].filter((k) => !keyToLeaf[k]);
  const gapByLeaf = {};
  (gaps.gaps || []).forEach((g) => {
    const n = keyToLeaf[g.subcat];
    if (n) (gapByLeaf[n] = gapByLeaf[n] || []).push(g);
  });

  // 5) crossref 미해소 → 소분류 매칭 (식별자 1개 또는 비범용 토큰 2개 이상)
  // S7 델타는 정규 런의 FINAL-0 보다 늦게 붙는다 — 재실행도 같은 입력을 보도록 뺀다(TUNING.excludeS7Delta).
  const unresolved = (crossref.items || []).filter((i) => (i.branch === 'keep' || i.branch === 'locate')
    && !(tuning.excludeS7Delta && i.origin === 'S7'));
  const xrefByLeaf = new Map();
  const anchorByLeaf = new Map();
  // 문장형 미정 항목은 그 문장이 나온 «자기 TC» 가 있는 소분류에만 붙인다 (isSentenceTerm 주석)
  const gStop = new Set([...STOP_BASE, ...G_GENERIC, ...autoStop]);
  const owns = sentenceOwner(gStop, tuning.sentenceOwnThreshold);
  const sentenceMode = (t) => tuning.sentenceOwnOnly && isSentenceTerm(t);
  leaves.forEach((lf) => {
    const hay = (lf.name + ' ' + lf.mid + ' ' + lf.major + ' ' + lf.items.map((x) => x.text).join(' ')).toLowerCase();
    xrefByLeaf.set(lf, unresolved.filter((u) => {
      if (sentenceMode(u.term)) return lf.items.some((x) => owns(u.term, x.text));
      const hits = tokenize(u.term).filter((w) => matchTok(hay, w));
      return hits.some(isIdent) || hits.length >= 2;
    }));
    const hitRows = cmRows.filter((r) => r.keywords.some((k) => k && hay.includes(k.toLowerCase())));
    const depths = hitRows.map((r) => (/^이전 기록/.test(r.src) ? 0 : r.src.split('-').length));
    anchorByLeaf.set(lf, { max: depths.length ? Math.max(...depths) : 0, srcs: [...new Set(hitRows.map((r) => r.src))], n: hitRows.length, rows: hitRows });
  });

  // ── 소분류 단위 감점 (히트맵 리포트용) ────────────────────────────────
  const scored = leaves.map((lf) => {
    const reasons = [];
    let score = 100;

    const jPlan = lf.items.filter((i) => i.jTag && /기획|업무 ?확인/.test(i.jTag));
    const jTodo = lf.items.filter((i) => i.jTag && /추후/.test(i.jTag));
    if (jPlan.length) {
      const p = pen('R1', jPlan.length); score -= p;
      reasons.push({ id: 'R1', d: -p, detail: `${jPlan.length}건 — ${jPlan.map((i) => i.stage + '-' + i.no).join(', ')}` });
    }
    // R2 — 배지(점수 0). 사실(그림 판독이 필요한 화면)은 남겨 메모의 QA 지침으로 쓴다. penalty>0 이면 종전처럼 감점.
    if (lf.needImage) {
      const p = pen('R2');
      if (p) { score -= p; reasons.push({ id: 'R2', d: -p, detail: '소분류 전체가 이미지 판독 의존' }); }
      else reasons.push({ id: 'R2', d: 0, badge: true, detail: '소분류 전체가 이미지 판독 의존' });
    }

    const xr = xrefByLeaf.get(lf) || [];
    const keeps = xr.filter((x) => x.branch === 'keep');
    const locs = xr.filter((x) => x.branch === 'locate');
    const xp = xrefPenalty(rules, keeps.length, locs.length);
    // terms = 기계용 원본 배열, detail = 사람이 읽는 줄. 항목 단계가 detail 을 다시 쪼개 쓰던 것을
    // 막기 위해 배열을 그대로 넘긴다 (2026-09-08 수리 — 아래 computeItems 주석 참조).
    if (xp.r3) { score -= xp.r3; reasons.push({ id: 'R3', d: -xp.r3, terms: keeps.map((k) => k.term), detail: keeps.map((k) => k.term).join(' / ') }); }
    if (xp.r4) { score -= xp.r4; reasons.push({ id: 'R4', d: -xp.r4, terms: locs.map((k) => k.term), detail: locs.map((k) => k.term).join(' / ') }); }

    const g = gapByLeaf[lf.name] || [];
    if (g.length) {
      const p = pen('R5', g.length);
      score -= p;
      reasons.push({ id: 'R5', d: -p, detail: `${g.length}건 (${[...new Set(g.map((x) => x.gen))].join(',')} / ${[...new Set(g.map((x) => x.stage))].join(',')})` });
    }

    const a = anchorByLeaf.get(lf);
    if (a.max <= 1) { const p = pen('R6'); score -= p; reasons.push({ id: 'R6', d: -p, detail: a.n ? `최대 깊이 ${a.max} (§${a.srcs.join(', §')})` : '커버리지 매핑 앵커 미검출' }); }

    // R7 — 설계기법 적용 '배지'. 점수에는 영향이 없다.
    //   축이 다른 감점을 상쇄하지 않는다는 원칙(2026-07-29 적대 리뷰) 때문에 감점 0일 때만 붙는데,
    //   그러면 100+8 이 클램프돼 실측 3,271건 중 점수 변동이 0건이었다. 보너스인 척하지 말고
    //   "기법이 적용됐다"는 사실만 남긴다.
    const note = (allocByLeaf[lf.name] || {}).note || '';
    if (/ST-\d|DT-\d|BVA|전이 전수|경계/.test(note) && !reasons.some((r) => r.d < 0)) {
      reasons.push({ id: 'R7', d: 0, badge: true, detail: note.slice(0, 60) });
    }

    score = Math.max(0, Math.min(100, score));
    return {
      ...lf, score, grade: gradeOf(score, tuning.bands),
      reasons, anchor: a, note,
      counts: {
        정상: lf.items.filter((i) => i.stage === '정상').length,
        부정: lf.items.filter((i) => i.stage === '부정').length,
        예외: lf.items.filter((i) => i.stage === '예외').length,
      },
      todo: jTodo.length, total: lf.items.length,
    };
  });

  // 섹션 역커버리지 (기획서 오버레이의 역방향 — 원본 파일은 읽기만)
  const bySection = {};
  cmRows.forEach((r) => {
    const top = /^이전 기록/.test(r.src) ? '이전 판본' : r.src.split('-')[0];
    const b = (bySection[top] = bySection[top] || { top, items: 0, anchors: new Set(), risk: { HIGH: 0, MEDIUM: 0, LOW: 0 }, shallow: 0, promoOut: 0 });
    b.items++; b.anchors.add(r.src);
    if (r.risk) b.risk[r.risk] = (b.risk[r.risk] || 0) + 1;
    if (!/^이전 기록/.test(r.src) && r.src.split('-').length === 1) b.shallow++;
    if (r.promo) b.promoOut++;
  });
  const sections = Object.values(bySection)
    .map((b) => ({ ...b, anchors: [...b.anchors].sort(), depth: [...b.anchors].filter((a) => a.split('-').length >= 3).length }))
    .sort((a, b) => (a.top === '이전 판본' ? 1 : b.top === '이전 판본' ? -1 : (+a.top) - (+b.top)));

  // 탐색 차터 후보 = 저확신도 × 고리스크 (리포트 참고용 — 별도 산출물 아님, 07-29 보류 결정)
  const RANK = { HIGH: 3, MEDIUM: 2, LOW: 1 };
  const charters = scored
    .map((s) => ({ ...s, priority: (100 - s.score) * RANK[s.risk] }))
    .filter((s) => s.grade === 'C' || s.grade === 'D' || (s.risk === 'HIGH' && s.score < 85))
    .sort((a, b) => b.priority - a.priority);

  // 진단 — 미해소 용어가 있는데 어느 소분류에도 매칭되지 않으면 R3/R4 감점이 통째로 사라진다.
  // 원인은 보통 대조가 용어를 정규화해 쓴 것(`중독·환각` → `중독환각`, `전투/처치` → `전투_처치`).
  // 실측(2026-07-30 1챕터): 이 상태에서 R3 발화 26.2%→0%, A 등급 73.8%→96% 로 조용히 관대해졌다.
  const diag = {
    unresolvedTerms: unresolved.length,
    matchedLeaves: leaves.filter((lf) => (xrefByLeaf.get(lf) || []).length).length,
    // 문장형 미정 항목 중 자기 TC 를 못 찾은 것 — 어느 TC 에도 감점되지 않는다. 사라진 게 아니라 여기로 온다.
    sentenceTerms: unresolved.filter((u) => sentenceMode(u.term)).length,
    sentenceOrphans: unresolved.filter((u) => sentenceMode(u.term)
      && !leaves.some((lf) => lf.items.some((x) => owns(u.term, x.text)))).map((u) => u.term),
  };

  // RULES 는 리포트의 라벨 조회용 — 오버라이드가 있으면 실제 적용된 표를 넘긴다.
  return { scored, sections, charters, skeleton, cmRows, RULES: rules, rules, tuning, pen, diag, autoStop, tokenize, gapUnmapped, gStop, owns, sentenceMode };
}

// ── 원문 직접 근거 대조 (2026-09-11) ────────────────────────────────────
// 「기획서에 있으면 이 감점은 무시하세요」 같은 문구로 확인을 사람에게 떠넘기지 않는다 — 원문은 이미 손에 있다.
// TC 문장의 내용어가 기획서 원문의 **한 칸**(표 셀 하나)에 groundThreshold 이상 들어 있으면 그 TC 는
// 원문에 직접 근거가 있다. 그런 TC 는
//   · R2(이미지 판독 의존) — 글로 된 원문이 있으니 성립하지 않는다
//   · R3(미해소 외부 의존) — 이 TC 의 기대결과는 원문에 명시돼 있다. 붙은 미정 항목은 흔한 단어
//     하나로 걸린 것이 대부분이다(실측 TC 142: 16건 전부 `시간`·`충전`·`상태에서` 류로 걸렸고, 이 TC
//     주제를 다룬 건 0건). 지우지 않고 참고(감점 0)로 남긴다 — 정말 관련 있는 미정 항목이 가려지지 않게.
// 검증(2026-09-11, 11,218건): 양성 표본 TC 142 = 79% 적중(§2-1 「예제 전송 버튼」) /
//   대조군 R1(설계자가 "기획서에 답 없음"이라 선언한 TC) 근거율 6% vs 전체 21% — 판정기가 헐겁지 않다.
//   영향: 근거 2,288건(20.4%) · 등급 이동 1,182건 · D 14.7%→11.9%.
// R1·R4·R5·R6 은 건드리지 않는다 (R1 은 설계자의 명시적 선언, R4 는 외부 값, R5·R6 은 커버리지 축).
//
// ⚠ 한국어는 조사·어미가 붙어 활용형이 스톱워드를 빠져나간다(`상태에서`·`선택하면`·`출력되는지`).
//   이 대조만은 어간을 떼어 비교한다. R3/R4 매칭(tokenize)은 건드리지 않는다 — 그쪽 임계는
//   2026-07-30 측정 후 종결된 축이다(SKILL.md 재제안 금지 ①).
const G_ENDINGS = ['되는지', '하는지', '있는지', '없는지', '되는가', '입니다', '합니다', '됩니다', '에서는', '으로는',
  '에서', '에게', '으로', '까지', '부터', '이며', '이면', '하면', '되면', '하는', '되는', '하고', '하여', '해서',
  '되어', '되고', '인지', '는지', '으면', '이다', '을', '를', '이', '가', '은', '는', '의', '에', '로', '와', '과',
  '도', '만', '면', '한', '된', '할', '될', '인'];
const G_GENERIC = ['선택', '상태', '출력', '표기', '정보', '영역', '화면', '버튼', '경우', '직후', '다시', '그대로',
  '유지', '표현', '규칙', '표시', '노출', '동작', '해당', '현재', '이미', '모두', '같은', '다른', '처리', '클릭',
  '진입', '팝업', '이후', '이전', '변경', '적용', '가능', '불가', '여부', '결과', '대상', '기준'];
const gStem = (w) => { for (const e of G_ENDINGS) if (w.length > e.length + 1 && w.endsWith(e)) return w.slice(0, -e.length); return w; };
const IMG_NAME = /[\w\-./]+\.(?:png|jpe?g|gif|webp)/gi;
function groundTokens(s, stop) {
  return [...new Set(String(s).replace(IMG_NAME, ' ').replace(/[*|[\]{}()'"`«»「」.,:;!?~=<>+\-#_\\/]/g, ' ')
    .split(/\s+/).map((w) => gStem(gStem(w.trim())))
    .filter((w) => w.length >= 2 && !stop.has(w) && !/^\d+$/.test(w)))];
}

/** 기획서 원문 → 근거 후보 «칸» 목록 (순수함수). 칸 = 표 셀 하나. 섹션 번호와 그 행의 머리 칸을 붙인다. */
function docCells(rawText, stop) {
  const cells = [];
  let sec = '';
  String(rawText).split('\n').forEach((line, i) => {
    const m = line.match(/^\s*(?:#+\s*)?(\d+(?:-\d+)*)[.)]?\s+\S/);
    if (m) sec = m[1];
    const parts = line.split('|').map((c) => c.trim());
    // 행의 머리 칸 = 이미지 파일명을 뺐을 때 글자가 남는 첫 칸 (예: 「예제 전송 버튼」)
    const label = parts.find((c) => c.replace(IMG_NAME, '').replace(/[*\s]/g, '').length > 0) || '';
    parts.forEach((c) => {
      const set = new Set(groundTokens(c, stop));
      if (set.size) cells.push({ sec, line: i + 1, text: c, label: c === label ? '' : label.replace(IMG_NAME, '').replace(/\*+/g, '').trim(), set });
    });
  });
  return cells;
}

/**
 * TC 문장 한 줄의 원문 직접 근거 (순수함수). 내용어가 minTokens 개 미만이면 판정하지 않는다(null).
 * 반환 cov 는 0~1. quote 는 그 칸에서 TC 와 가장 많이 겹치는 조각 둘을 원문 순서로 잇는다
 * (동률이면 뒤쪽 — TC 의 기대결과는 대개 원문 조각의 끝에 온다. TC 142 의 "…등급 부족 안내만 출력합니다").
 */
function groundOf(text, cells, stop, minTokens = 3) {
  const T = groundTokens(text, stop);
  if (T.length < minTokens || !cells.length) return null;
  let best = null;
  for (const c of cells) {
    const n = T.filter((w) => c.set.has(w)).length;
    if (!best || n > best.n) best = { n, c };
  }
  if (!best || !best.n) return { cov: 0, sec: '', line: 0, label: '', quote: '' };
  // 원문은 Confluence→마크다운 변환본이라 `AreaType\_Battlefield` 처럼 이스케이프가 섞여 있다 — 인용할 때 벗긴다.
  const pieces = best.c.text.replace(IMG_NAME, ' ').split(/\s+[*+]\s+|(?<=[.다])\s{2,}/)
    .map((p) => p.replace(/\*+/g, '').replace(/\\([_*[\]()#+\-.!`|])/g, '$1').trim()).filter(Boolean);
  const ranked = pieces.map((p, i) => ({ p, i, n: T.filter((w) => new Set(groundTokens(p, stop)).has(w)).length }))
    .filter((x) => x.n > 0).sort((a, b) => (b.n - a.n) || (b.i - a.i)).slice(0, 2).sort((a, b) => a.i - b.i);
  return {
    cov: best.n / T.length, sec: best.c.sec, line: best.c.line, label: best.c.label,
    quote: ranked.map((x) => x.p).join(' … '),
  };
}

// ── 문장형 미정 항목 (2026-09-11) ─────────────────────────────────────────
// 대조 입력(설계의 「기획 확인 필요 항목」)에는 낱말(「남은 시간 표현 공통 규칙」)만이 아니라
// **TC 문장 통째**(「…상세 정보가 그대로 유지되는지 확인」)가 섞여 온다. 문장은 흔한 단어가 많아
// 낱말 기준(비범용 토큰 1개) 매칭으로 **같은 화면의 거의 모든 TC 에 붙는다** — 기능A은
// TC 1건당 미정 항목이 평균 8.8개였고 99% 가 D 였다(확신도가 아무 정보도 못 주는 포화 상태).
// 문장형은 그 문장이 나온 «자기 TC» 에만 붙인다. 자기 TC = 용어의 내용어가 TC 본문에
// sentenceOwnThreshold 이상 들어 있는 TC (groundOf 를 TC 본문 한 칸에 대고 잰다).
// ⚠ 분류는 **어미로만** 한다. 길이로 가르면 「파티 획득 알림 유지 시간 확정값 (DA_UIData …)」 같은
//   긴 명사구가 문장형으로 섞인다 — 첫 측정에서 30자 초과 명사구 321건을 섞어 효과를 약 4배 부풀렸다.
// 실측(2026-09-11, 11,218건): 문장형 101건 · 등급 이동 105건 · 점수 하락 0 · 기능A D 84.5%→75.5%.
// 자기 TC 를 못 찾은 문장형(고아, 실측 22건)은 어디에도 붙이지 않고 diag.sentenceOrphans 로 드러낸다.
// 낱말형 매칭(tokenize·itemXrefMinTokens)은 건드리지 않는다 — 그쪽 임계는 재제안 금지 ① 로 종결된 축이다.
const isSentenceTerm = (t) => /(는지|되는지|하는지)(\s*확인)?\s*$|확인\s*$/.test(String(t).trim());
function sentenceOwner(stop, th) {
  const cache = new Map();
  return (term, text) => {
    if (!cache.has(text)) cache.set(text, docCells(text, stop));
    const g = groundOf(String(term).replace(/\s*확인\s*$/, ''), cache.get(text), stop, 1);
    return !!(g && g.cov >= th);
  };
}

// ── TC(항목) 단위 확신도 ────────────────────────────────────────────────
// 소분류 점수 = "이 화면 전체가 얼마나 근거 있나" / 항목 점수 = "이 TC 한 줄이".
//   · 항목 고유 : R1(그 항목의 [J:업무 확인사항]) · R5(그 단계의 gap) · R3/R4(항목 문장 매칭) · R6(항목별 앵커 깊이)
//   · 소분류 상속 : R2(이미지 마커 — 화면 전체 속성)
function computeItems(SPEC, override) {
  const ctx = compute(SPEC, override);
  const { scored, cmRows, tokenize, tuning, pen, rules, gStop, owns, sentenceMode } = ctx;
  const out = [];
  // 원문 직접 근거 — confluence_raw.md 가 없으면(구 런·픽스처) 대조를 쉬고 종전 점수 그대로 간다.
  let cells = [];
  try { cells = docCells(fs.readFileSync(path.join(SPEC, 'confluence_raw.md'), 'utf8'), gStop); } catch (e) { if (e.code !== 'ENOENT') throw e; }

  scored.forEach((lf) => {
    const r2 = lf.reasons.find((r) => r.id === 'R2');
    const r7leaf = /ST-\d|DT-\d|BVA|전이 전수|경계/.test(lf.note || '');
    const xrefs = lf.reasons.filter((r) => r.id === 'R3' || r.id === 'R4');

    lf.items.forEach((it, ii) => {
      const reasons = [];
      let score = 100;
      const hay = (it.text + ' ' + lf.name).toLowerCase();
      // R3/R4 매칭 말뭉치는 별도 — 'text' 로 두면 소분류명이 항목 근거로 새는 것을 막는다.
      const xhay = tuning.itemXrefHaystack === 'text' ? it.text.toLowerCase() : hay;

      // 원문 직접 근거 — 이 TC 문장이 기획서 한 칸에 거의 그대로 있는가 (위 groundOf 주석)
      const ground = cells.length ? groundOf(it.text, cells, gStop, tuning.groundMinTokens) : null;
      const grounded = !!(ground && ground.cov >= tuning.groundThreshold);

      // R1 — 그 항목에 직접 붙은 미결 질의만 (원문 근거가 있어도 빼지 않는다 — 설계자의 명시적 선언이다)
      if (it.jTag && /기획|업무 ?확인/.test(it.jTag)) { const p = pen('R1'); score -= p; reasons.push({ id: 'R1', d: -p, detail: `${it.stage}-${it.no}` }); }

      // R2 — 화면 전체가 이미지 의존이면 전 항목 상속. 단 이 TC 가 글로 된 원문에 근거가 있으면 참고로만 남긴다.
      if (r2) {
        if (grounded) reasons.push({ ...r2, d: 0, waived: true, inherited: true });
        else { score += r2.d; reasons.push({ ...r2, inherited: true }); }
      }

      // R5 — 그 항목의 단계에 gap이 걸린 경우만
      const r5 = lf.reasons.find((r) => r.id === 'R5');
      if (r5 && new RegExp(it.stage).test(r5.detail)) { const p = pen('R5'); score -= p; reasons.push({ id: 'R5', d: -p, detail: r5.detail, stage: it.stage }); }

      // R3/R4 — 용어 단위로 항목 문장에 실제 걸리는 것만 (걸린 용어를 terms로 보존).
      // 감점은 소분류와 같은 xrefPenalty 로 계산한다 — 여기서 분기별로 따로 pen() 하면
      // keep·locate 가 각각 기준 감점을 물어 순서 역전이 항목 단위에서 되살아난다.
      // ⚠ 2026-09-08 수리 — 예전에는 소분류의 detail 문자열을 ' / ' 로 **되쪼개** 용어를 복원했다.
      //   대조가 내는 용어 이름 자체에 ' / ' 가 들어가면(`거래소 / 보상 UI / 정보보기 / 채팅창(툴팁 진입점)`)
      //   용어 1건이 4건으로 불어나 건수 스케일링이 상한까지 뛴다. 실측(장비 아이템 비교 TC 037):
      //   소분류 R3 −33(keep 2건)인데 항목 R3 −45(4건) — **항목이 자기 소분류보다 더 깎이는 역전**.
      //   → 문자열을 되쪼개지 않고 terms 배열을 그대로 쓴다. (구 confidence.json 호환용 폴백 유지)
      const xhit = { R3: [], R4: [] };
      xrefs.forEach((r) => {
        xhit[r.id] = (r.terms || String(r.detail).split(' / ')).filter((t) => {
          if (sentenceMode(t)) return owns(t, it.text);   // 문장형은 자기 TC 에만 (isSentenceTerm 주석)
          const tk = tokenize(t).filter((w) => matchTok(xhay, w));
          return tk.some(isIdent) || tk.length >= tuning.itemXrefMinTokens;
        });
      });
      // 원문 근거가 있으면 keep 은 참고로 돌리고 locate 는 keep 없는 기준으로 다시 잰다 —
      // xrefPenalty 는 keep 이 기준 감점을 선점하면 locate 에 증분만 물리므로, keep 을 뺀 채 그 값을
      // 쓰면 locate 가 덜 깎인다.
      const xp = xrefPenalty(rules, grounded ? 0 : xhit.R3.length, xhit.R4.length);
      [['R3', xp.r3], ['R4', xp.r4]].forEach(([id, p]) => {
        if (!xhit[id].length) return;
        const base = { id, detail: xhit[id].join(' / '), terms: xhit[id].map((t) => t.split(/[（(]/)[0].trim()) };
        if (id === 'R3' && grounded) { reasons.push({ ...base, d: 0, waived: true }); return; }
        if (!p) return;
        score -= p;
        reasons.push({ ...base, d: -p });
      });

      // 항목별 기획서 앵커 (커버리지 매핑 키워드 → 원문 섹션 위치)
      const hitRows = cmRows.filter((r) => r.keywords.some((k) => k && hay.includes(k.toLowerCase())));
      let anchors = [...new Set(hitRows.map((r) => r.src))];
      const depths = hitRows.filter((r) => !/^이전 기록/.test(r.src)).map((r) => r.src.split('-').length);
      const maxD = depths.length ? Math.max(...depths) : 0;
      if (!anchors.length) anchors = lf.anchor.srcs;   // 항목 매칭 실패 시 소분류 앵커로 폴백

      // 「이 TC를 쓴 이유」의 근거 행 — 커버리지 매핑에서 이 항목을 낳은 줄 1건(메인).
      // 적중 키워드가 많은 줄 → 그래도 같으면 더 깊은 섹션 순. 항목이 못 물면 소분류 적중 행으로
      // 폴백한다(앵커 폴백과 같은 원천). 점수와 무관한 표시 전용 필드다.
      const nKw = (r) => r.keywords.filter((k) => k && hay.includes(k.toLowerCase())).length;
      const whyPool = (hitRows.length ? hitRows : (lf.anchor.rows || [])).filter((r) => !/^이전 기록/.test(r.src));
      const why = whyPool.slice().sort((a, b) => (nKw(b) - nKw(a)) || (secDepth(b.src) - secDepth(a.src)))[0] || null;

      // R6 — 이 항목을 콕 집은 앵커가 없거나 1단계뿐일 때
      if (maxD <= 1) { const p = pen('R6'); score -= p; reasons.push({ id: 'R6', d: -p, detail: anchors.length ? `§${anchors.join(' §')}` : '매핑 안 됨' }); }

      // R7 — 배지 (점수 영향 없음, 위 소분류 블록 주석 참조)
      if (r7leaf && !reasons.some((r) => r.d < 0)) {
        reasons.push({ id: 'R7', d: 0, badge: true, detail: (lf.note || '').slice(0, 60), inherited: true });
      }

      score = Math.max(0, Math.min(100, score));
      const unimplemented = !!(it.jTag && /추후/.test(it.jTag));
      out.push({
        leaf: lf.name, major: lf.major, mid: lf.mid, risk: lf.risk,
        stage: it.stage, no: it.no, text: it.text,
        score, grade: unimplemented ? 'N' : gradeOf(score, tuning.bands),
        unimplemented, reasons, anchors,
        why: why ? { src: why.src, item: why.item, point: why.point, risk: why.risk } : null,
        tech: r7leaf ? String(lf.note || '').trim() : '',
        // 원문 근거 — 판정선을 넘은 것만 근거로 싣는다. 못 넘은 것도 일치율은 남긴다(감사·튜닝용).
        ground: grounded ? { cov: Math.round(ground.cov * 100), sec: ground.sec, line: ground.line, label: ground.label, quote: ground.quote } : null,
        groundCov: ground ? Math.round(ground.cov * 100) : null,
      });
    });
  });
  // 시트에 찍히는 건 항목 점수다 → 조용한 누락 판정도 항목 기준으로 한다.
  // (소분류는 말뭉치가 화면 전체라 매칭되면서 개별 항목 문장은 하나도 안 걸리는 경우가 있다.)
  ctx.diag = {
    ...ctx.diag,
    matchedItems: out.filter((i) => i.reasons.some((r) => r.id === 'R3' || r.id === 'R4')).length,
    // 원문 근거 — 칸 0 이면 confluence_raw.md 가 없어 대조를 쉰 런이다(종전 점수 그대로)
    groundCells: cells.length,
    groundedItems: out.filter((i) => i.ground).length,
  };
  ctx.diag.xrefSilentMiss = ctx.diag.unresolvedTerms > 0 && ctx.diag.matchedItems === 0;
  return { items: out, ...ctx };
}

// ── 스탬핑 진입 게이트 (fail-loud) ──────────────────────────────────────
// 2026-08-16 기능AC_v3: 파서가 항목 0건을 내자 시트 전 행이 드리프트로 떨어졌는데
// confidence_apply.js 는 "색칠 0행 · 드리프트 218행"을 **경고 한 줄**로 찍고 rc=0 으로 끝났다.
// finalize.sh 는 그걸 FINAL-0:✓ 로 보고했다. 확신도가 통째로 빠진 시트가 정상 완주로 보인다.
// → 아래 두 조건은 경고가 아니라 실패다. 판정만 여기(순수함수)에 두고 종료는 호출자가 한다.
const STAMP_DRIFT_MAX = 0.5;   // 드리프트가 전체의 절반을 넘으면 매핑이 깨진 것으로 본다
function stampGate({ items = 0, matched = 0, drift = 0, driftMax = STAMP_DRIFT_MAX } = {}) {
  if (!items) {
    return { ok: false, code: 'no_items',
      msg: '설계서에서 TC 항목을 0건 파싱했습니다 — tc_design.md 의 "## 분류 그룹핑 트리" 형식을 확인하세요 (소분류 "- 이름 [리스크] [플랫폼]" / 항목 "→ 정상-1: 본문")' };
  }
  const total = matched + drift;
  if (total && drift / total > driftMax) {
    return { ok: false, code: 'drift',
      msg: `설계와 시트가 어긋납니다 — 점수 없는 행 ${drift}/${total} (${Math.round(drift / total * 100)}%, 허용 ${Math.round(driftMax * 100)}%). 소분류명·검증단계 순번이 설계서와 다른지 확인하세요` };
  }
  return { ok: true };
}

// ── 시트 행 ↔ 설계 항목 매핑 (순수함수 — test/confidence.test.js 가 잠근다) ────────────
// 시트는 B/C/D를 그룹 첫 행에만 쓰므로 fill-down 후 (대·중·소분류) 연속 구간(span)을 만들고,
// 구간 안에서 검증단계별 순번을 세어 설계 항목을 찾는다.
//
// ⚠ 키에 중분류가 들어가는 이유 (2026-09-04 기능AI_v2 실사고 28행):
//   교차 관심사 대분류(ESC·뒤로가기 키 입력 등)는 다른 대분류와 **같은 소분류명**(=화면)을 쓴다.
//   구 키(소분류+단계+번호)는 구간마다 순번이 1부터 다시 세지므로 두 구간이 같은 키를 만들고,
//   뒤 구간이 앞 구간의 설계 항목에 조용히 붙는다 — 드리프트로도 안 잡혀 오채점이 보이지 않는다.
//   → 중분류를 포함한 키를 먼저 보고, 설계서에서 소분류명이 유일할 때만 구 키로 폴백한다(하위호환).
function mapRowsToItems(rows, items) {
  const byMidKey = new Map(items.map((i) => [`${i.mid}\0${i.leaf}\0${i.stage}\0${i.no}`, i]));
  const midsOfLeaf = new Map();
  items.forEach((i) => {
    if (!midsOfLeaf.has(i.leaf)) midsOfLeaf.set(i.leaf, new Set());
    midsOfLeaf.get(i.leaf).add(i.mid);
  });
  const byLeafKey = new Map(items
    .filter((i) => midsOfLeaf.get(i.leaf).size === 1)
    .map((i) => [`${i.leaf}\0${i.stage}\0${i.no}`, i]));

  const spans = [];
  let leaf = '', major = '', mid = '';
  for (let i = 1; i < rows.length; i++) {
    const mj = (rows[i][1] || '').trim(), md = (rows[i][2] || '').trim(), lf = (rows[i][3] || '').trim();
    if (mj) major = mj;
    if (md) mid = md;
    if (lf) leaf = lf;
    const last = spans[spans.length - 1];
    if (last && last.leaf === leaf && last.mid === mid && last.end === i - 1) last.end = i;
    else spans.push({ leaf, mid, major, start: i, end: i });
  }

  const perRow = [], drift = [];
  spans.forEach((sp) => {
    if (sp.major === '기본기능') return;
    const ctr = {};
    for (let i = sp.start; i <= sp.end; i++) {
      const st = (rows[i][4] || '').trim();
      ctr[st] = (ctr[st] || 0) + 1;
      const it = byMidKey.get(`${sp.mid}\0${sp.leaf}\0${st}\0${ctr[st]}`)
              || byLeafKey.get(`${sp.leaf}\0${st}\0${ctr[st]}`);
      if (!it) { drift.push({ row: i + 1, tcid: rows[i][0], leaf: sp.leaf }); continue; }
      perRow.push({ row: i, tcid: rows[i][0], it });
    }
  });
  return { perRow, drift };
}

module.exports = { bareSec, secDepth, compute, computeItems, RULES, TUNING, STOP_BASE, penaltyOf, xrefPenalty, stampGate, STAMP_DRIFT_MAX, mapRowsToItems, docCells, groundOf, isSentenceTerm };
