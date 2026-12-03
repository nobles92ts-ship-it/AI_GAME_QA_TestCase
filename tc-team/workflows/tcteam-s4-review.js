export const meta = {
  name: 'tcteam-s4-review',
  description: 'tc-v3 S4 — 적대 3렌즈 리뷰 + 판정자 fix_plan (주변감지)',
  phases: [{ title: 'Lens', detail: '3렌즈 병렬 진단' }, { title: 'Judge', detail: '상호반박 → fix_plan' }],
}

const A = typeof args === 'string' ? JSON.parse(args) : (args || {})
const W = A.workdir

const FINDINGS_SCHEMA = {
  type: 'object', required: ['findings'],
  properties: { findings: { type: 'array', items: {
    type: 'object', required: ['tc_id', 'severity', 'issue', 'suggested_fix'],
    properties: {
      tc_id: { type: 'string' }, severity: { type: 'string', enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] },
      issue: { type: 'string' }, suggested_fix: { type: 'string' },
      kind: { type: 'string', enum: ['edit', 'add', 'delete'] },
    },
  } } },
}

const LENSES = [
  { key: 'structure', focus: `구조·규칙 렌즈. \`${W}/tcteam_snapshot.json\`(rows: [A,B,C,D,E,F,G,H,I,J])과 \`${W}/tc_design.md\`을 Read. 점검: J열 화이트리스트(빈값/추후 구현/구현 우선순위 낮음/업무 확인사항/BUG-N만) · 검증단계(정상/부정/예외) 적정 · 기본기능 섹션 최상단 · 무의미 중복 TC(정상을 기대결과 변화 없이 부정/예외 복제) · 대/중/소 분류 정합. \`${W}/eval_digest.md\`가 있으면 Read해 [공통]+[structure] 섹션 기준(EVAL-19·16·14·04·17·02 배분, 추후구현 정책)을 추가 적용.
**⚠ \`${W}/dup_report.json\`이 있으면 반드시 Read** — dup_gate(결정론)가 뽑은 중복 후보다. \`exact\`(F열 완전 동일)는 **확정 중복**이니 delete 또는 차별화 edit를 반드시 제안하라(테스터가 두 행을 구별할 수 없다). \`similar\`(자카드 후보)는 정당한 분리(BVA 상·하한, 소형/대형 등 조건이 실제로 다른 경우)일 수 있으니 원문·분류를 보고 판정하라 — 병합할 때는 어느 쪽을 남길지 명시. 기계가 못 잡는 의미 중복(어순 교체·동의어)도 이 리포트를 단서로 추가 탐색하라. \`stamps\`(유사 쌍을 이은 묶음이 소분류 3곳 이상 — 같은 틀 문장의 반복)는 쌍 대신 **묶음 단위로** 보라는 단서다. 확정 중복이 아니다 — 인스턴스마다 기대값이 실제로 다르면 유지하고, 같은 관측의 재서술(EVAL-07 기존 기준)일 때만 병합을 제안하라. 묶음 크기만 보고 delete를 내지 마라(커버리지 원장이 봉합으로 되살린다).` },
  { key: 'quality', focus: `품질 렌즈. \`${W}/tcteam_snapshot.json\`을 Read. F열 점검: 사람이 그대로 실행 가능한 사람언어 · 구체적 기대결과(막연한 "동작" 금지) · 추상표현(올바르게/정상적으로/적절히/제대로/문제없이/정합/불일치 없이) 없는가 · 1 TC=1 검증포인트 · 부정/예외에 사전상태 명시. \`${W}/eval_digest.md\`가 있으면 Read해 [공통]+[quality] 섹션 기준(EVAL-03 예외6종·15 "또는"·18 내부표기)을 추가 적용.

**⚠ \`${W}/item_cite_report.json\` + \`${W}/item_dict.json\`이 있으면 반드시 Read** — 아이템 실명 병기 검사다(규칙 SSoT=tc-설계.md §아이템 실명 병기).
리포트의 \`detail[]\`:
- \`placeholder_no_index\`·\`unknown_item_name\`·\`cite_with_scope_all\`(HIGH)·\`duplicate_cite\`(MEDIUM)는 **기계가 확정한 위반**이라 드롭 금지 — 전건 edit 패치를 내라.
- \`missing_cite\`는 **위반이 아니라 질문지**다. 그 행을 실행하려면 테스터가 그 아이템을 직접 골라야 하는가(축1)? ①상태로만 등장 ②관측 주체가 장비·버튼·탭 ③유형 전수가 검증 대상 ④한 문장에서 이미 지목 — 이 중 하나면 **그대로 두고**, 아니면 \`유형(예: 실아이템명)\` 병기 edit를 제안하라. 어떤 개체냐가 기대결과를 바꾸면(축2) 기대결과도 그 개체 기준으로 확정하라(예: 무기 강화 주문서 → 무기 탭).
- 예시는 반드시 \`item_dict.json\` 의 \`examples[].cite\`/\`name_index\` 에서 고르라 — 기억·추측으로 아이템명을 쓰면 \`unknown_item_name\`으로 되돌아온다.
- \`zero_combos\`에 있는 조합을 전제한 행은 **delete 하지 말고** J='업무 확인사항' + 업무 확인 요청 등재를 제안하라 — 그 케이스가 현행 테이블에 없다는 사실이 근거다.
- \`excluded\`가 크고 \`missing_cite\`가 0이면 "위반 없음"이 아니라 제외 규칙이 다 먹었을 수 있다 — 표본 몇 행을 직접 확인하라.` },
  { key: 'crossref', focus: `기획서 원문 대조 렌즈. \`${W}/tcteam_snapshot.json\`과 \`${W}/slices.json\`(sections=원문 헤딩 조각, rules=원문 규칙 앵커)을 Read. slices **원문** 기준으로: TC가 원문 수치/문구 정확 반영 · 원문에 있으나 미전개된 **커버리지 누락**(add 제안) · 원문에 없는 내용을 TC가 추론하지 않았는가(기획서 추론 금지). 파생본 아닌 slices 원문만 근거. \`${W}/eval_digest.md\`가 있으면 Read해 [공통]+[crossref] 섹션 기준(EVAL-12 상태전이·13 결정테이블·20 데이터시트 대상행·10 섹션 전수+추후구현 TC화·11 취소선 교차)을 추가 적용.
**⚠ \`${W}/origin_report.json\`이 있으면 반드시 Read** — origin_gate(결정론)가 뽑은 **원문 미근거 후보**다. \`interaction_verb\`(HIGH)는 그 동작 어간이 기획서 원문에 0건이라는 뜻 = 상식 기반 창작 후보(7차 회고 유형 D 형상). \`coordinate\`는 좌표 창작/행·열 뒤바뀜(유형 A), \`direction\`(LOW)은 이미지에만 있는 배치 정보 단정 의심이다.
이 리포트는 **후보이지 판정이 아니다** — 원문 문맥을 직접 확인하고 판정하라: ①원문에 근거가 없고 자명하지도 않으면 delete 또는 J='업무 확인사항' 제안 ②'뒤로가기 → 닫힘'처럼 원문 서술에서 논리적으로 도출되면 유지(사유를 남겨라). 근거 없는 항목을 TC로 유지하는 것도, 정당한 TC를 지우는 것도 둘 다 오류다.` },
]

phase('Lens')
const lensResults = await parallel(LENSES.map(l => () =>
  agent(`너는 TC 리뷰어의 "${l.key}" 렌즈다. 아래 관점으로만 진단(타 렌즈 영역 침범 금지). 확실한 것만, 없으면 빈 배열.\n\n${l.focus}\n\n각 결함에 tc_id·severity·issue·suggested_fix·kind.`,
    { label: `lens:${l.key}`, phase: 'Lens', model: 'sonnet', schema: FINDINGS_SCHEMA }
  ).then(r => ({ lens: l.key, findings: r ? r.findings : [] }))
))

phase('Judge')
const allFindings = lensResults.flatMap(r => r.findings.map(f => ({ ...f, lens: r.lens })))

const FIXPLAN_SCHEMA = {
  type: 'object', required: ['patches', 'rationale'],
  properties: {
    rationale: { type: 'string' },
    patches: { type: 'array', items: {
      type: 'object', required: ['op', 'reason'],
      properties: {
        op: { type: 'string', enum: ['edit_cell', 'add_row', 'delete_row'] },
        tc_id: { type: 'string' }, col: { type: 'string', enum: ['F', 'J', 'E', 'G'] },
        before: { type: 'string' }, after: { type: 'string' }, after_tc_id: { type: 'string' },
        row: { type: 'object', properties: { b: { type: 'string' }, c: { type: 'string' }, d: { type: 'string' }, e: { type: 'string' }, f: { type: 'string' }, g: { type: 'string' }, j: { type: 'string' } } },
        reason: { type: 'string' },
      },
    } },
  },
}

const fixplan = await agent(
  `너는 리뷰 판정자다. 3렌즈 findings를 상호 검증(상호반박)해 **실제 수정만** fix_plan(patches)으로 확정한다. 오탐·중복·저가치는 드롭.\n\n` +
  `\`${W}/tcteam_snapshot.json\`을 Read해 실제 tc_id(A열)와 현재 셀값 확인.\n` +
  `**결정론 게이트 산출물도 Read하라(있으면)**: \`${W}/dup_report.json\`의 \`exact\`(F열 완전 동일)는 렌즈가 놓쳤더라도 **네가 직접 delete/차별화 패치를 내야 한다** — 기계가 확정한 사실이라 드롭 금지. \`${W}/origin_report.json\`의 HIGH 항목은 원문 근거 부재 후보이니 원문을 확인해 유지/삭제/업무확인 중 하나로 반드시 처리하라.\n` +
  `⚠ 중복을 인지했으면 **문구를 더 비슷하게 만드는 edit 금지** — 병합(delete)하거나 조건 차이를 F열에 드러내라(2026-07-28 실측: 판정자가 중복을 알고도 사전상태 문구를 맞춰 자카드 0.94로 악화시킨 사례).\n` +
  `규칙:\n` +
  `- edit_cell: {op, tc_id, col(F/J), before(현재값 그대로), after, reason}. F/E의 after는 추상표현 금지·사람언어·단일문장.\n` +
  `- add_row: {op, after_tc_id(앵커), row:{b,c,d,e,f,g,j}, reason}. 커버리지 누락 신규행. g는 정확히 PC|모바일|PC/모바일. **⚠ 앵커는 같은 소분류(d)의 마지막 행으로 골라 그룹 분산(V-17) 방지**.\n` +
  `- J열은 설명문이 아닌 상태 플래그다. edit_cell.after(J)와 add_row.row.j는 빈값|추후 구현|구현 우선순위 낮음|업무 확인사항|BUG-N 중 하나만 정확히 써라. 기획 확인 사유의 문장은 reason에 쓴다.\n` +
  `- delete_row: {op, tc_id, reason}. 무의미 중복만.\n` +
  `- 재현 수단: after(F)·row.f 가 화면에서 볼 수 없는 것(판정 기록·전투 기록·로그·서버 기록·내부 수치)을 봐야 하거나 지금 빌드와 다른 설정값을 전제하면, 먼저 "${W}/tc_design.md" 에서 「재현수단」「재현 수단 필요 항목」을 검색하라. 배분표 비고에 「재현수단: <수단>」으로 확보된 수단만 문장에 쓸 수 있다. 「재현 수단 필요 항목」에 올라 있거나 어디에도 없는 수단이면 그 패치를 내지 않는다 — 화면에서 볼 수 있는 결과로 같은 결함을 잡을 수 있으면 그 표현으로 고치고, 못 잡으면 rationale 에 「재현 수단 필요: <tc_id> <무엇>」 한 줄만 남긴다.\n` +
  `- 확신 없으면 배제. patches 비어도 정상.\n\n## findings\n${JSON.stringify(allFindings, null, 1)}`,
  { label: 'judge', phase: 'Judge', model: 'sonnet', schema: FIXPLAN_SCHEMA, effort: 'high' }
)

return { lensCounts: lensResults.map(r => ({ lens: r.lens, n: r.findings.length })), allFindings, fixplan }
