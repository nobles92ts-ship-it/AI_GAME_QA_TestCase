#!/usr/bin/env bash
# run_pipeline_s1only.sh — tc-team S1 설계 체인 러너 (설계→검수→수정→대조주입, 07-27 tc-team 이주)
#
# 목적: STEP 사이 LLM(팀장) 턴 경유를 제거 — 시작 시퀀스→STEP 1~6→완료처리를 단일 프로세스로
#       연속 실행. 모든 분기(재진입·STEP 3 라우팅·ⓑ 복구)는 인라인 자동 해결.
#
# 정지 예외 4종 (멈추는 게 더 안전한 경우만):
#   exit 10 — 인증 만료 (사용자만 해결 가능)
#   exit 13 — 같은 STEP 재시도 한도 도달 (transition rc=2, state=failed 마킹 후 중단)
#   exit 14 — 무결성·수지 불일치 / 시트 부작용 검출 (계속하면 데이터 오염)
#   exit 15 — CLI 한도·모델 가용성 실패 (pipeline_retry rc=11 — 재실행 대기)
#   그 외 오류 exit 1
#   ※ STEP 5/6 완전 silent(step_recover rc=5)는 exit 16 즉시 멈춤이 아니라 자동 재시도
#     — 한도 3회 소진 시 do_transition rc=2 → stop_attempts(state=failed, exit 13)로 멈춤.
#
# 전제: specs/[기능명]/confluence_raw.md + sheet_info.txt 준비됨 (팀장이 fetch 후 호출)
# 사용: bash run_pipeline_s1only.sh --feature <기능명> --sheet-id <ID> --conf-url <URL>

set -uo pipefail

# 경로 해석(2026-07-29 이식성): tc-team/scripts/ → ../.. = 프로젝트 루트
# pwd -W = git-bash에서 Windows 형(C:/...)으로 출력. node.exe에 env로 넘길 때 /c/... 형은 깨진다.
PROJECT_ROOT="${TCTEAM_PROJECT_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && { pwd -W 2>/dev/null || pwd; })}"

NODE="${TCTEAM_NODE:-node}"
UTIL="$PROJECT_ROOT/scripts/util"
SPECS="$PROJECT_ROOT/team/specs"
CONFIG="$PROJECT_ROOT/team/tc_config.json"   # MYGAME 대조 토글 (crossref_brain: off|on)
RUNAGENT="$UTIL/run-agent.sh"
# 엔진 선택 (2026-10-01, QABot Codex 이식) — TCTEAM_ENGINE=codex 면 LLM 단계 전부 codex exec(run-agent-codex.sh). 기본·그 밖의 값 = claude 그대로.
if [[ "${TCTEAM_ENGINE:-claude}" == "codex" ]]; then RUNAGENT="$UTIL/run-agent-codex.sh"; fi
RETRY="$UTIL/pipeline_retry.sh"
GUARD="$UTIL/silent_exit_guard.sh"
# Resolve executable code beside this script; TCTEAM_PROJECT_ROOT may isolate data.
EVIDENCE_AUDIT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../lib" && { pwd -W 2>/dev/null || pwd; })/design_evidence_audit.js"
CLI_BASE='-p --permission-mode bypassPermissions'
# 설계자(tc-team-designer) 호출 출력 상한 — 2026-09-12 오너 결정(a). CLI 기본 64000 은 대형 기획서에서
# effort max 사고 한 턴만으로 넘친다(09-11 기능X 508행: 64K 절단 5회 → 128K 재기동 최대 응답 85,077).
# 명시 env 가 이긴다. 검수·대조 호출과 v2 엔진(run-agent.sh 공유)은 CLI 기본 그대로 — 근거=next_run_verify 「S1 설계자가 CLI 출력 상한 64K 에 걸린다」
DESIGNER_MAX_OUT="${CLAUDE_CODE_MAX_OUTPUT_TOKENS:-128000}"
# S1 opus 자리(설계자 STEP 1 · 분석 공백 시 STEP 3 설계수정) 모델 — 2026-09-24 오너 결정: S1 만 claude-opus-5-5 (effort max 유지).
# run-agent.sh 의 opus 핀(기본 claude-opus-5)은 v2 엔진과 공유라 건드리지 않고 이 체인 안에서만 기본값을 준다. 명시 env 가 이긴다.
# 되돌리기 = env 한 줄: TCTEAM_OPUS_MODEL=claude-opus-5 — 근거 = 사내 감사 문서(공개 배포본 미포함) §3 · next_run_verify ㉑ · 테스트 test/s1_opus_pin.test.js
export TCTEAM_OPUS_MODEL="${TCTEAM_OPUS_MODEL:-claude-opus-5-5}"
# 자식 격리 — run-agent.sh 가 사용자 설정(플러그인·훅·MCP 커넥터·전역 규칙)을 끊고 에이전트 md 의 tools: 대로 띄운다(감사 P2-a·b).
# 이 체인 안에서만 켠다(v2 엔진 무영향). 되돌리기 = env 한 줄: TCTEAM_ISOLATE=0 — 테스트 test/runagent_isolate.test.js
export TCTEAM_ISOLATE="${TCTEAM_ISOLATE:-1}"

FEAT="" ; SHEET_ID="" ; CONF_URL="" ; RESUME="" ; LOCAL=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --feature)  FEAT="$2"; shift 2 ;;
    --sheet-id) SHEET_ID="$2"; shift 2 ;;
    --conf-url) CONF_URL="$2"; shift 2 ;;
    --resume-from) RESUME="$2"; shift 2 ;;
    --local)    LOCAL=1; shift ;;   # 시트 없는 런 (Google 미사용): 착수 공지·드라이브 업로드 생략. run_pipeline_full.sh --no-sheet(AI 버전 tc-team-ai)가 쓴다
    *) echo "알 수 없는 인자: $1" >&2; exit 1 ;;
  esac
done
# 로컬 모드: 시트 ID 없이도 동작 (create_gsheet argv 자리만 채움 — 로컬 분기에서 무시됨)
[[ "$LOCAL" == "1" && -z "$SHEET_ID" ]] && SHEET_ID="LOCAL_XLSX"
# 시트 없는 런은 드라이브에도 안 올린다 — 구글 연결이 없는 PC에서 설계자가 업로드 실패에 걸리지 않게 (2026-10-08)
DRIVE_STEP="→ 드라이브 업로드." ; DRIVE_STEP3="드라이브 재업로드."
[[ "$LOCAL" == "1" ]] && { DRIVE_STEP="(드라이브 업로드 생략 — 시트 없는 런. tc-설계.md Step 12 를 건너뛰고 drive_links 는 빈 배열)" ; DRIVE_STEP3="(드라이브 재업로드 생략 — 시트 없는 런)" ; }
[[ -n "$FEAT" && -n "$SHEET_ID" ]] || { echo "사용법: --feature <명> --sheet-id <ID> [--conf-url <URL>] [--resume-from step3-blocker|step4|step5|step6|final] [--local]" >&2; exit 1; }

# 정지 예외 후 구간 재개 (--resume-from): 시작 시퀀스·앞 STEP 스킵, 산출물은 specs 기존 파일 사용
START=0
case "$RESUME" in
  "")            START=0 ;;
  step3-blocker) START=3 ;;   # STEP 4 blocker 정지 후: STEP 3(blocker) → 4 → 5 → 6 → 완료처리
  step4)         START=4 ;;
  step5)         START=5 ;;
  step6)         START=6 ;;
  final)         START=7 ;;
  *) echo "잘못된 --resume-from: $RESUME (step3-blocker|step4|step5|step6|final)" >&2; exit 1 ;;
esac

SPEC="${TCTEAM_SPEC_DIR:-$SPECS/$FEAT}"
STATEJSON="${TCTEAM_STATE_FILE:-$PROJECT_ROOT/team/state.json}"
TAB="$FEAT"
CHAIN_LOG="$SPEC/chain.log"
[[ -f "$SPEC/confluence_raw.md" ]] || { echo "[CHAIN] confluence_raw.md 없음 — 셋업 먼저" >&2; exit 1; }
RAW_SIZE=$(wc -c < "$SPEC/confluence_raw.md" 2>/dev/null | tr -d '[:space:]')
# 수치 확인 먼저 — `[[ -lt ]]` 는 비수치·빈 값을 조용히 0 으로 본다(에러도 rc 도 없다).
# 그대로 두면 wc 실패가 "크기 500B 미만"으로 둔갑해 진짜 원인을 감춘다(측정 실패 ≠ 파일이 작음).
[[ "$RAW_SIZE" =~ ^[0-9]+$ ]] || { echo "[CHAIN] confluence_raw.md 크기 측정 실패(wc 출력='$RAW_SIZE') — 파일 접근 권한·경로 확인" >&2; exit 1; }
echo "[CHAIN] confluence_raw.md 크기: ${RAW_SIZE}B" >&2
[[ "$RAW_SIZE" -lt 500 ]] && { echo "[CHAIN] confluence_raw.md 크기 이상(<500B) — fetch 재확인" >&2; exit 1; }

# 접점 축 추출 보장 (SKILL.md S0-3 / rules/tc-분석.md §3.11) — 멱등·비차단.
# S0 는 .sh 밖(호출자 소관, run_pipeline_full.sh:18)이라 LLM 이 건너뛰면 조용히 안 돈다.
# 대조가 self-gate 로 미발화하던 것과 정확히 같은 자리 → 결정론 호출로 한 번 더 보장한다.
# 이미 있으면 재생성하지 않고(멱등), 실패해도 런을 막지 않는다(|| true).
if [[ ! -f "$SPEC/impact_scope.json" ]]; then
  "$NODE" "$PROJECT_ROOT/tc-team/lib/impact_scope.js" "$SPEC" --quiet >>"$CHAIN_LOG" 2>&1 || true
fi
echo "[CHAIN] impact_scope: $([[ -f "$SPEC/impact_scope.json" ]] && "$NODE" -e "const c=require('$SPEC/impact_scope.json').counts;process.stdout.write(\`hop1=\${c.hop1} hop2=\${c.hop2} 승격=\${c.promoted} 참고=\${c.reference}\`)" 2>/dev/null || echo '미생성(그래프 미색인 가능 — 인박스 판정 확인)')" >&2

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" | tee -a "$CHAIN_LOG"; }
stop_auth()      { log "[STOP:인증] $1 — 재인증 후 재실행"; exit 10; }
stop_attempts()  {
  log "[STOP:한도] $1 — 카운터 확인 후 재실행"
  # rc=2 (attempts 한도) → 사양: 현재 기능 state=failed 마킹 후 중단
  FEATURE_NAME="$FEAT" TCTEAM_STATE_JSON="$STATEJSON" "$NODE" -e "
const fs=require('fs');const f=process.env.TCTEAM_STATE_JSON;
const d=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):{specs:[]};
const feat=process.env.FEATURE_NAME;
const s=(d.specs=d.specs||[]).find(x=>x&&x.feature===feat);
if(s){s.state='failed';s.updated_at=new Date().toISOString();s.failure_reason='attempts 한도 도달 (transition rc=2)';}
else d.specs.push({feature:feat,state:'failed',review_round:0,tab_name:'',updated_at:new Date().toISOString(),failure_reason:'attempts 한도 도달 (transition rc=2)'});
fs.writeFileSync(f,JSON.stringify(d,null,2));
" >>"$CHAIN_LOG" 2>&1 || log "[STOP:한도][경고] state=failed 마킹 실패 — 무시하고 중단"
  exit 13
}
stop_quota()     { log "[STOP:자원] $1 — 한도·모델 가용성 실패, 체인 로그 확인 후 재개"; exit 15; }
stop_integrity() { log "[STOP:무결성] $1 — 사람 확인 필요 (백업탭 보존됨)"; exit 14; }

# step_result 판정: ok / silent / fail:<error>
check_step() { # $1=기대 step
  "$NODE" -e "
const fs=require('fs');
try{
  const r=JSON.parse(fs.readFileSync('$SPEC/step_result.json','utf8'));
  if(r.step!==$1){console.log('silent');process.exit(0);}
  if(r.status!=='success'){console.log('fail:'+(r.error||''));process.exit(0);}
  console.log('ok');
}catch(e){console.log('silent');}
"
}

audit_design_evidence() { # Current declared baseline only, never rewrite source/design.
  "$NODE" "$EVIDENCE_AUDIT" "$SPEC" >>"$CHAIN_LOG" 2>&1
  local erc=$?
  [[ $erc -eq 0 || $erc -eq 4 ]] || stop_integrity "$1 근거/설정값 감사 입력·실행 오류"
  EVIDENCE_HIGH=$("$NODE" -e "const d=JSON.parse(require('fs').readFileSync('$SPEC/design_evidence_audit.json','utf8'));console.log(d.summary.high)")
  [[ "$EVIDENCE_HIGH" =~ ^[0-9]+$ ]] || stop_integrity "$1 근거/설정값 감사 결과 오류"
  log "[$1] 설정값 전달 감사 HIGH=$EVIDENCE_HIGH (의미·픽셀·정책 확인은 C-06/C-16 검수)"
  return "$erc"
}

# ── 인수 게이트 — 자식의 자기신고가 아니라 산출물 실물을 부모가 직접 본다 ──────
# [왜] check_step 은 자식이 쓴 step_result.json 의 status 한 줄만 본다. 실측(2026-08-23):
#      step_result.json 122건이 전부 status=success 인데, 같은 시점 team/state.json 은
#      11/97 이 done 이 아니었다 — 자기신고는 실패를 보고한 적이 한 번도 없다.
#      출력 상한 소진으로 산출물이 절단돼도(88.3분 손실 사고) rc=0 · success 로 끝난다.
# [무엇] handoff_gate.py 가 0바이트·크기미달·코드펜스 홀수·표 행 미완결을 결정론으로 잡는다.
# [임계] 실측으로 정했다 — analysis.md 최소 2,494B / tc_design.md 최소 5,775B (n=165).
#        기존 산출물 165/165 가 아래 값으로 통과함을 확인한 뒤 배선했다(오탐 0).
CLAUDE_HOME="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
HGATE="${TCTEAM_HANDOFF_GATE:-$CLAUDE_HOME/scripts/handoff_gate.py}"
HPY="${TCTEAM_PYTHON:-python}"
handoff_md() { # $1=파일 $2=최소바이트 $3..=필수마커
  local f="$1" mb="$2"; shift 2
  if [[ ! -f "$HGATE" ]]; then
    log "[인수게이트][경고] 게이트 없음 — 건너뜀: $HGATE"
    return 0
  fi
  local args=("$HPY" "$HGATE" md "$f" --min-bytes "$mb")
  local m
  for m in "$@"; do args+=(--require "$m"); done
  "${args[@]}" >>"$CHAIN_LOG" 2>&1
}

do_transition() { # state round prev attempts_file attempts_max(optional)
  local state="$1" round="$2" prev="$3" afile="${4:-}" amax="${5:-}"
  local args=(--feature "$FEAT" --state "$state" --review-round "$round" --sheet-id "$SHEET_ID" --tab "$TAB")
  [[ -n "$prev" ]] && args+=(--prev-step "$prev")
  [[ -n "$afile" ]] && args+=(--attempts-file "$afile" --attempts-max "$amax")
  bash "$UTIL/transition.sh" "${args[@]}" >>"$CHAIN_LOG" 2>&1
  local rc=$?
  [[ $rc -eq 2 ]] && stop_attempts "transition $state attempts 한도"
  [[ $rc -ne 0 ]] && { log "[CHAIN] transition $state rc=$rc"; exit 1; }
  return 0
}

# ── 시작 시퀀스 ──────────────────────────────────────────────────────────────
if [[ $START -eq 0 || ! -f "$SPEC/.pipeline_start_epoch" ]]; then date +%s > "$SPEC/.pipeline_start_epoch"; fi
if [[ $START -eq 0 ]]; then log "[CHAIN] 시작 — $FEAT (체인 모드)"; else log "[CHAIN] 재개 — $FEAT (resume-from=$RESUME)"; fi

if [[ $START -eq 0 ]]; then
FEATURE_NAME="$FEAT" TCTEAM_STATE_JSON="$STATEJSON" "$NODE" -e "
const fs=require('fs');const f=process.env.TCTEAM_STATE_JSON;
const d=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):{specs:[]};
const feat=process.env.FEATURE_NAME;
const allDone=!d.specs.length||d.specs.every(s=>s.state==='done');
if(allDone)d.currentBatch=[];
d.currentBatch=(d.currentBatch||[]).filter(x=>x&&typeof x==='string');
if(!d.currentBatch.includes(feat))d.currentBatch.push(feat);
fs.writeFileSync(f,JSON.stringify(d,null,2));
" >>"$CHAIN_LOG" 2>&1

# 착수 공지 — per-feature 항목 파일 + 기능별 dedup 격리 (stale 공유 .kickoff_items.json / 잔존 suppress 마커 충돌 방지, 2026-07-14)
if [[ "$LOCAL" == "1" ]]; then log "[SLACK] 시트 없는 런(--local) — 착수 공지 생략 (시트 링크가 없다)"
else
printf '[{"feature":"%s","confluence":"%s"}]\n' "$FEAT" "${CONF_URL:-}" > "$SPEC/.kickoff_item.json"
"$NODE" "$UTIL/send_slack_tc_request.js" --items "$SPEC/.kickoff_item.json" \
  --sheet "https://docs.google.com/spreadsheets/d/$SHEET_ID/edit" --dedup-dir "$SPEC" >>"$CHAIN_LOG" 2>&1 \
  && log "[SLACK] 착수 공지 OK" || log "[SLACK][경고] 실패 — 계속"
# QA 일감 담당 갱신 — 사내 전용 단계(공개 배포본 미포함)
:  # (사내 전용 — 공개 배포본은 건너뛴다)
fi
fi

# 실행락 — 주인은 "런 전체"이지 이 하위 단계가 아니다 (2026-07-31 정리).
#   상위(run_pipeline_full.sh · 세션 드라이버)가 이미 잡았으면 건드리지 않고,
#   단독 실행이면 여기서 잡고 trap 으로 반드시 푼다(완료·중단 공통).
# 이전에는 문서에 없는 두 번째 락($SPEC/.pipeline.lock — 구 v2 체인 scripts/util/run_pipeline.sh:132
#   에서 물려받음)을 걸기만 하고 푸는 코드가 없어 폴더마다 영구 잔존했다(실측 9곳·최고령 21일).
#   편집 가드가 그 유령 락을 "실행 중"으로 오독해 끝난 런 뒤 3시간 동안 .sh 편집을 막았고,
#   반대로 3시간 넘는 런은 보호를 잃었다. 정본 락은 SKILL.md S0-0 의 team/.pipeline.lock 하나뿐.
TEAMLOCK="${TCTEAM_LOCK_FILE:-$PROJECT_ROOT/team/.pipeline.lock}"
if [[ ! -f "$TEAMLOCK" ]]; then
  date +%s > "$TEAMLOCK"
  trap 'rm -f "$TEAMLOCK"' EXIT
fi
[[ $START -eq 0 ]] && do_transition designing 0 ""


# ── STEP 0-사전 (조건부·결정론) — 아이템 실명 사전 생성 (2026-08-13 신설) ────────
# 왜 STEP 1 앞인가: 아이템 실명은 tc_design.md 의 **leaf(확인 내용)** 에 박혀야 한다.
#   S3 문장화(tcteam-s3-fmap)는 leaf 를 받아 F열 문장을 만들 뿐 사전을 읽지 않으므로,
#   설계가 leaf 에 안 넣으면 "세공 재료 아이템을…" 같은 유형만 적힌 문장이 시트까지 간다(실측 44건).
# 기능과 무관한 전역 사전이라 analysis.md 를 기다릴 필요가 없다 → 가장 이른 지점에 둔다.
# off/원본없음/모듈없음 = 스킵(현행 동작 100% 동일, exit 4). fail-safe 비차단.
ITEMDICT=$("$NODE" -e "try{const c=JSON.parse(require('fs').readFileSync('$CONFIG','utf8'));process.stdout.write(c.item_dict==='on'?'on':'off')}catch(e){process.stdout.write('off')}" 2>/dev/null)
[[ -z "$ITEMDICT" ]] && ITEMDICT=off
# 원본 경로도 config 에서 읽는다 — 머신마다 트렁크 위치가 다르다(하드코딩 금지).
IDT=$("$NODE" -e "try{const c=JSON.parse(require('fs').readFileSync('$CONFIG','utf8'));process.stdout.write(c.item_dict_tables||'')}catch(e){process.stdout.write('')}" 2>/dev/null)
IDG=$("$NODE" -e "try{const c=JSON.parse(require('fs').readFileSync('$CONFIG','utf8'));process.stdout.write(c.item_dict_gamestring||'')}catch(e){process.stdout.write('')}" 2>/dev/null)
# ⚠ 삭제·재생성은 반드시 START 가드 **안**에서 한다. 밖에 두면 --resume-from step4 재개 때
#   기존 사전을 지우고 재생성하지 않아, S4 quality 렌즈가 파일을 못 찾고 조용히 넘어간다.
#   (crossref 쪽 rmSync 가 STEP 2 블록 안에 있는 것과 같은 이유)
if [[ "$ITEMDICT" == "on" && $START -le 1 ]]; then
  "$NODE" -e "require('fs').rmSync('$SPEC/item_dict.json',{force:true})" 2>/dev/null || true
  IDARGS=(--out "$SPEC/item_dict.json")
  [[ -n "$IDT" ]] && IDARGS+=(--tables "$IDT")
  [[ -n "$IDG" ]] && IDARGS+=(--gamestring "$IDG")
  "$NODE" "$PROJECT_ROOT/tc-team/lib/item_dict.js" "${IDARGS[@]}" >>"$CHAIN_LOG" 2>&1
  idrc=$?
  case $idrc in
    0) log "[STEP 0-사전] 아이템 사전 생성 — $("$NODE" -e "try{const d=JSON.parse(require('fs').readFileSync('$SPEC/item_dict.json','utf8'));const s=(d.systems||[]).map(x=>x.key+'='+x.item_count).join(' ');const z=(d.combos||[]).filter(c=>c.item_count===0).map(c=>c.systems.join('+'));process.stdout.write('아이템 '+d.item_count+'종 / '+s+(z.length?(' / 겸용0건 '+z.length+'조합'):''))}catch(e){process.stdout.write('파싱불가')}" 2>/dev/null)" ;;
    4) log "[STEP 0-사전] 스킵 — 원본 테이블/모듈 없음 (비차단)" ;;
    *) log "[STEP 0-사전][경고] 생성기 비정상 종료 rc=$idrc — fail-safe 스킵(비차단)" ;;
  esac
elif [[ "$ITEMDICT" == "on" ]]; then
  # 재개 런: 기존 사전을 그대로 재사용한다(지우지 않는다).
  if [[ -f "$SPEC/item_dict.json" ]]; then log "[STEP 0-사전] 재개 — 기존 사전 재사용"
  else log "[STEP 0-사전][경고] 재개인데 사전 없음 — 실명 병기 없이 진행(비차단). 필요하면 START=0 으로 재실행"; fi
else
  log "[STEP 0-사전] 스킵 (item_dict=$ITEMDICT)"
fi

# ── STEP 0-답변 (결정론 · 2026-11-06 오너 「v2·v3~v7 최신 것이 가장 완벽한 분석서가 되도록」) ──────────
# 같은 기능(이름에서 초안_·_vN 을 뺀 것 + page id)을 앞서 돌린 판들의 기획자 답 → $SPEC/prior_answers.md.
# 설계자가 새 analysis.md 의 C-1·C-2 에 확정 사양으로 녹인다(rules/tc-분석.md §기획 답변 승계). 없으면 조용히 스킵.
# 실례: 기능BO 답 20건 · 초안_기능BL 답 13건 — 각 _v2 런이 하나도 몰랐다.
PRIOR_LINE=""
if [[ $START -le 1 ]]; then
  AXD=$("$NODE" -e "try{const c=JSON.parse(require('fs').readFileSync('$CONFIG','utf8'));process.stdout.write(c.answers_extra_dir||'')}catch(e){process.stdout.write('')}" 2>/dev/null)
  AARGS=(collect "$SPEC"); [[ -n "$AXD" ]] && AARGS+=(--extra "$AXD")
  if pout=$("$NODE" "$PROJECT_ROOT/tc-team/lib/answers_merge.js" "${AARGS[@]}" 2>&1); then
    log "[STEP 0-답변] 이전 판 기획자 답 ${pout#prior }건"
  else
    log "[STEP 0-답변][경고] 수집 실패(비차단): $pout"
  fi
fi
[[ -f "$SPEC/prior_answers.md" ]] && PRIOR_LINE="
- 이전 판 기획자 답: $SPEC/prior_answers.md (있으면 반드시 Read — 확정 사양으로 analysis.md 에 녹인다. 규칙 SSoT=tc-분석.md §기획 답변 승계)"

# ── STEP 1 설계 (opus) ───────────────────────────────────────────────────────
if [[ $START -le 1 ]]; then
log "[STEP 1] 설계자 모델 $TCTEAM_OPUS_MODEL (S1 opus 자리 · 되돌리기 env TCTEAM_OPUS_MODEL=claude-opus-5)"
log "[STEP 1] 설계 시작 (출력 상한 $DESIGNER_MAX_OUT)"
HANDOFF="## HANDOFF
- 기능명: $FEAT
- STEP: 1 (step_result.json의 step 필드에 그대로 기재)
- 기획서 원문 파일: $SPEC/confluence_raw.md
- Confluence URL: ${CONF_URL:-} (참조용)
- specs 경로: $SPEC
- 아이템 실명 사전: $SPEC/item_dict.json (있으면 소비 — 재현스탭에 아이템 유형을 일반명사로 쓸 때 대표 실아이템 병기. 규칙 SSoT=tc-설계.md §아이템 실명 병기. 없으면 현행대로 유형만 기재)${PRIOR_LINE}

## 작업 지시
confluence_raw.md 읽어 analysis.md + tc_design.md 생성 → 직변환 사전 게이트(tc-설계.md Step 11.5, exit 0 필수) $DRIVE_STEP
tc-학습.md 활성 설계 패턴 반영 필수 — 특히 P-18(상태이상·연출 상호작용 4유형), P-19(서술형 섹션을 대조표에 분해), P-20(BVA 상·하한 분리, 통합 1건 금지), P-22(자원 증감 소분류의 재접속복구·롤백·동시요청·반복재판정 4유형), P-23(열거값은 값 수만큼 개별 전개, '각 ~별' 통합 1건 금지), P-25(기획서 병기·미정의를 한쪽으로 단정 금지 — 세션 복구 계열 포함), P-26(재현스탭 전제·조작·관측 3요소 + 측정 불가 부사 금지), P-29(미구현·발생불가 기능에 TC 생성 금지).
Confluence MCP 재호출 금지."
bash "$GUARD" "$SPEC/step_result.json" -- bash -c "
CLAUDE_CODE_MAX_OUTPUT_TOKENS='$DESIGNER_MAX_OUT' RUNAGENT_DEBUG_FILE='$SPEC/step1_debug.log' bash '$RETRY' '$SPEC/step1_stderr.log' -- \
bash '$RUNAGENT' $CLI_BASE --model opus --effort max --agent tc-team-designer \"\$0\"" "$HANDOFF" >>"$CHAIN_LOG" 2>&1
rc=$?
[[ $rc -eq 10 ]] && stop_auth "STEP 1"
[[ $rc -eq 11 ]] && stop_quota "STEP 1"
[[ $rc -eq 12 ]] && stop_attempts "STEP 1 silent exit 3회 (GUARD)"
[[ $rc -eq 0 ]] || { log "[STEP 1] 호출 실패 rc=$rc — 과거 success JSON 재사용 금지"; exit "$rc"; }
[[ "$(check_step 1)" == "ok" ]] || { log "[STEP 1] 실패: $(check_step 1)"; exit 1; }
handoff_md "$SPEC/analysis.md"  1024        || stop_integrity "STEP 1 인수게이트 — analysis.md (절단/미달)"
handoff_md "$SPEC/tc_design.md" 2048 "## "  || stop_integrity "STEP 1 인수게이트 — tc_design.md (절단/미달)"
log "[STEP 1] 완료"
fi

# ── STEP 2 설계검수 (sonnet) ─────────────────────────────────────────────────
NEEDS_FIX=0; GAP=0
if [[ $START -le 2 ]]; then
do_transition design_reviewing 0 1
# ── STEP 2-대조 (조건부·결정론) — bash가 MYGAME 뇌 대조를 강제 호출 (LLM 자율 의존 제거, 2026-06-19) ──
# off/파일없음/뇌 미탑재 = 스킵(현행 동작 100% 동일). on = 전용 tc-team-대조 에이전트 무조건 호출 + fail-safe(비차단).
CROSSREF=$("$NODE" -e "try{const c=JSON.parse(require('fs').readFileSync('$CONFIG','utf8'));process.stdout.write(c.crossref_brain==='on'?'on':'off')}catch(e){process.stdout.write('off')}" 2>/dev/null)
[[ -z "$CROSSREF" ]] && CROSSREF=off
# 색인 이름도 config 에서 읽는다 — tc-대조.md §도구 "하드코딩 금지"의 이행 (2026-07-30 드리프트 수정:
# 규칙은 config 를 읽으라고 했는데 아래 핸드오프가 "brain-corpus" 를 리터럴로 박아 config 가 무력했다).
XSRC=$("$NODE" -e "try{const c=JSON.parse(require('fs').readFileSync('$CONFIG','utf8'));process.stdout.write(c.crossref_source||'brain-corpus')}catch(e){process.stdout.write('brain-corpus')}" 2>/dev/null)
[[ -z "$XSRC" ]] && XSRC=brain-corpus
"$NODE" -e "require('fs').rmSync('$SPEC/brain_crossref.json',{force:true})" 2>/dev/null || true
if [[ "$CROSSREF" == "on" ]]; then
  log "[STEP 2-대조] MYGAME 뇌 대조 시작 (crossref_brain=on)"

  # ── xlsx 원본 추출 (결정론 · 비차단) — 2026-09-11 신설 ──────────────────────────────
  # 대조가 xlsx 값을 apply 하려면 원본을 열어야 하는데, LLM 에게 코드를 돌리라고 부탁하는 구조는
  # 실측으로 한 번도 발화하지 않았다(기능A: locate 13건이 "로컬 xlsx 미열람"만 남김).
  # → 사실(셀 값)은 코드가 파일로 내려놓고, 에이전트는 Read 만 한다. 본 대조·S4·S7 델타가 같은 파일을 쓴다.
  "$NODE" -e "require('fs').rmSync('$SPEC/xlsx_extract.md',{force:true})" 2>/dev/null || true
  XTM=$("$NODE" -e "try{const c=JSON.parse(require('fs').readFileSync('$CONFIG','utf8'));process.stdout.write(c.crossref_tablemap||'')}catch(e){process.stdout.write('')}" 2>/dev/null)
  XMR=$("$NODE" -e "try{const c=JSON.parse(require('fs').readFileSync('$CONFIG','utf8'));process.stdout.write(String(c.xlsx_extract_max_rows||200))}catch(e){process.stdout.write('200')}" 2>/dev/null)
  XEARGS=(--raw "$SPEC/confluence_raw.md" --tablemap "${XTM:-{WORK_ROOT}/<프로젝트>_관리/_테이블맵.md}" --out "$SPEC/xlsx_extract.md" --max-rows "${XMR:-200}")
  # 대조 질문이 지목한 시트도 뜬다(2026-10-26) — 원문에만 기대면 tc_design·analysis 에만 나오는 시트가 빠졌다.
  XEARGS+=(--extra "$SPEC/tc_design.md" --extra "$SPEC/analysis.md")
  [[ -n "$IDT" ]] && XEARGS+=(--tables "$IDT")
  "$NODE" "$PROJECT_ROOT/tc-team/lib/xlsx_extract.js" "${XEARGS[@]}" >>"$CHAIN_LOG" 2>&1
  xerc=$?
  case $xerc in
    0) log "[STEP 2-대조] xlsx 추출 — $(grep -c '^### ' "$SPEC/xlsx_extract.md" 2>/dev/null || echo 0)시트 → xlsx_extract.md" ;;
    4) log "[STEP 2-대조] xlsx 추출 스킵 — 참조 시트 0건 또는 원본/테이블맵 없음 (비차단)" ;;
    *) log "[STEP 2-대조][경고] xlsx 추출기 비정상 종료 rc=$xerc — fail-safe 스킵(비차단)" ;;
  esac

  # ── 사전 색인 게이트 (C) + 자동 복구 (A) — 2026-08-23 신설 ─────────────────────────
  # 배경: context-mode KB 는 프로젝트 디렉터리마다 갈린다(sha256(projectDir)[:16]).
  #   체인은 대조 에이전트를 $PROJECT_ROOT 에서 돌리는데 뇌는 {WORK_ROOT} KB 에만 색인돼 있어
  #   질의가 아무리 정확해도 전량 "No results found" 였다. 그 출력이 §1.6 정상 경로인
  #   '무적중 → 전 항목 keep' 과 구분되지 않아 오래 안 보였다(2026-08-23 진단 문서 참조).
  # 이 게이트는 "찾아봤는데 없다"(정상) 와 "찾아볼 곳이 없었다"(결함) 를 갈라놓는다.
  # KB 는 아래에서 에이전트를 XPROJ 로 cd 해 띄우므로 게이트와 에이전트가 같은 KB 를 본다(환경변수만 박았을 땐 갈렸다 — 2026-09-11).
  XPROJ="$PROJECT_ROOT"
  XBUNDLE=$("$NODE" -e "try{const c=JSON.parse(require('fs').readFileSync('$CONFIG','utf8'));process.stdout.write(c.crossref_bundle||'')}catch(e){process.stdout.write('')}" 2>/dev/null)
  XGATE="$PROJECT_ROOT/tc-team/lib/crossref_source_gate.py"
  XSYNC="$PROJECT_ROOT/tc-team/lib/brain_index_sync.py"
  XPY="${TCTEAM_PYTHON:-python}"
  XSKIP=""
  if [[ -f "$XGATE" ]]; then
    "$XPY" "$XGATE" --project-dir "$XPROJ" --source "$XSRC" --bundle "$XBUNDLE" \
      --json "$SPEC/crossref_gate.json" >/dev/null 2>&1
    XG=$?
    if [[ $XG -ne 0 ]]; then
      log "[STEP 2-대조][게이트] 색인 이상(code=$XG · MISSING=3 STALE=4 NO_KB=5) — 자동 복구 시도: $XSRC → $XPROJ"
      if [[ -f "$XSYNC" && -n "$XBUNDLE" ]]; then
        "$XPY" "$XSYNC" --project-dir "$XPROJ" --source "$XSRC" --bundle "$XBUNDLE" \
          --node "$NODE" >>"$CHAIN_LOG" 2>&1 || true
        "$XPY" "$XGATE" --project-dir "$XPROJ" --source "$XSRC" --bundle "$XBUNDLE" \
          --json "$SPEC/crossref_gate.json" >/dev/null 2>&1
        XG=$?
      fi
      if [[ $XG -eq 0 ]]; then
        log "[STEP 2-대조][게이트] 자동 복구 성공 — 대조 진행"
      else
        XSKIP="색인 부재/복구 실패(code=$XG)"
        log "[STEP 2-대조][게이트][차단] $XSKIP — 대조 스킵. 이것은 '무적중'이 아니라 '찾아볼 색인이 없었다'이다."
      fi
    fi
  fi
  # 게이트 실패 = 에이전트를 부르지 않는다. 부르면 그 결과가 '무적중 keep' 으로 위장된다.
  if [[ -n "$XSKIP" ]]; then
    "$NODE" -e "require('fs').writeFileSync('$SPEC/brain_crossref.json',JSON.stringify({source_run:'$FEAT',items:[],discovered:[],counts:{in:0,apply:0,locate:0,discover:0,keep:0},skipped:true,skip_reason:'$XSKIP',_note:'대조 미실행 — 색인 게이트 차단. 무적중이 아니다(crossref_gate.json 참조).'},null,2))" 2>/dev/null || true
  else

  # 입력 범위 = tc-대조.md §1.1(09-09 확장): tc_design.md 「업무 확인사항」 전량 ∪ C-1 ∪ B-2 (2026-09-25 수리).
  # 옛 인계서는 C-1·B-2 만 적어 설계의 C-2 유래 업무확인이 본 대조에서 빠졌고, 검수 「미대조 업무확인」 HIGH →
  # STEP 3 재대조가 대신 받았다(v95 18건 · v91 5건 · v93 2건). 테스트 test/s1_crossref_cwd.test.js 가 스텁이 받은 인계서로 본다.
  XHANDOFF="## HANDOFF
- 기능명: $FEAT
- specs 경로: $SPEC
- 설계 파일: $SPEC/tc_design.md (입력 = 「업무 확인사항」 블록 전량 — C-1 승급분만이 아니라 C-2 분석자 코멘트 유래도 여기 있다)
- 분석 파일: $SPEC/analysis.md (입력 = C-1 미지정값 '필수' + B-2 외부 의존성)
- 산출: $SPEC/brain_crossref.json (tc-대조.md §2.1 스키마)

## 작업 지시
tc-대조.md §1.1 입력 범위대로 tc_design.md 「업무 확인사항」 전량 ∪ analysis.md C-1·B-2(같은 항목은 한 번만)를 제2의 뇌(MYGAME 위키 색인, ctx_search source=\"$XSRC\")에 대조 → brain_crossref.json 생성. 입력 항목마다 결과 1건(무적중도 keep).
4분기(apply/locate/discover/keep) + 가드 전부 ON(스텁·(작성중)·애매·출처없음→keep).
로컬 데이터테이블 값: $SPEC/xlsx_extract.md 를 먼저 Read — 필요한 시트 블록이 있으면 그 값으로 apply(approved:true)하고 source 에 블록 제목을 그대로 옮긴다. 없으면 locate(tc-대조.md §1.2-2).
컬럼의 뜻(의미·단위·0/빈 칸의 뜻)을 묻는 항목은 <GAMEDATA_ROOT>/TableDocs 를 Grep 해 그 컬럼 줄이 답 전체면 apply(approved:true) — 「확인 안 됨」류 줄·값을 묻는 질문은 제외(tc-대조.md §1.2-2).
§1.6 비파괴: 무적중·빈입력·뇌 미탑재·에러 = keep(또는 counts.in=0) 빈 JSON 저장 후 정상 종료. step_result.json 건드리지 말 것."
  # 작업 폴더를 XPROJ(게이트가 검사한 KB 의 프로젝트)로 못박는다 — 서브셸이라 체인의 작업 폴더는 그대로다.
  # 환경변수만으로는 안 된다: claude 가 띄운 context-mode 는 KB 를 claude 자신의 작업 폴더로 고른다.
  # 2026-09-11 사본 실측(같은 입력·작업 폴더만 바꿈): 프로젝트 밖에서 띄우면 게이트는 초록인데 에이전트는 그 폴더 해시로
  # 새로 생긴 빈 KB 를 봤다("Knowledge base is empty" — 위키 출처 0 · keep 15/28). 루트에서 띄우면 위키 출처 11 · keep 10/29.
  # crossref_delta.sh(S4·S7)와 같은 고정이다. 환경변수는 작업 폴더와 같은 값이라 그대로 둔다.
  ( cd "$XPROJ" && \
    CLAUDE_PROJECT_DIR="$XPROJ" CONTEXT_MODE_PROJECT_DIR="$XPROJ" \
    RUNAGENT_DEBUG_FILE="$SPEC/crossref_debug.log" bash "$RUNAGENT" $CLI_BASE --model sonnet --agent tc-team-대조 "$XHANDOFF" ) >>"$CHAIN_LOG" 2>&1 \
    || log "[STEP 2-대조][경고] 대조 에이전트 비정상 종료 — fail-safe 스킵(비차단)"
  fi   # XSKIP 분기 종료
  if [[ -f "$SPEC/brain_crossref.json" ]]; then
    XC=$("$NODE" -e "try{const c=JSON.parse(require('fs').readFileSync('$SPEC/brain_crossref.json','utf8'));const it=c.items||[];const ap=it.filter(x=>x.branch==='apply'&&x.approved===true).length;const lo=it.filter(x=>x.branch==='locate').length+it.filter(x=>x.branch==='apply'&&x.approved!==true).length;const di=it.filter(x=>x.branch==='discover').length+(c.discovered||[]).length;const ke=it.filter(x=>x.branch==='keep').length;process.stdout.write('apply='+ap+' locate='+lo+' discover='+di+' keep='+ke)}catch(e){process.stdout.write('파싱불가')}" 2>/dev/null)
    log "[STEP 2-대조] 완료 — $XC"
    # counts 정규화 (2026-09-07) — 에이전트가 발굴을 discovered[] 에만 담고 counts.discover=0 으로 남겨
    # 사람이 JSON 만 보면 오독한다(실측: 로그 discover=1 vs 파일 0). 판정은 안 건드리고 집계만 맞춘다.
    "$NODE" "$PROJECT_ROOT/tc-team/lib/crossref_counts_normalize.js" "$SPEC/brain_crossref.json" --quiet >>"$CHAIN_LOG" 2>&1 || true
    # 스텁 가드 오판 검사 (2026-09-07, 비차단) — tc-대조.md §1.4·§1.5 는 "스텁 판정 전 ⓑ 내용어 재질의"를
    # 이미 규정하고 2026-07-31 사고까지 적어 두었는데 2026-09-06 에 재발했다(스텁 사유 3건 중 2건 오판).
    # 문구로는 안 고쳐지므로 실제 Vault 파일 본문 줄 수로 기계가 반증한다. exit 3=후보 있음(신호).
    XSTUB=$("$NODE" "$PROJECT_ROOT/tc-team/lib/crossref_stub_audit.js" "$SPEC/brain_crossref.json" --quiet 2>/dev/null; echo "rc=$?")
    if [[ "$XSTUB" == *"rc=3"* ]]; then
      XSN=$("$NODE" -e "try{const a=JSON.parse(require('fs').readFileSync('$SPEC/crossref_stub_audit.json','utf8'));process.stdout.write(a.suspects.map(s=>s.id+':'+s.doc+'('+s.body_lines+'줄)').join(', '))}catch(e){process.stdout.write('')}" 2>/dev/null)
      log "[STEP 2-대조][경고] 스텁 가드 오판 후보 — $XSN · 본문이 있는 문서를 스텁으로 보고 keep 처리했다. ⓑ 내용어 재질의 필요(비차단)"
    fi
    # 해소율 경고 (비차단, 2026-07-31) — 전 항목 keep 이어도 파이프라인은 정상 종료하므로
    # 무인 런에서는 이 한 줄이 "뇌가 헛돌았다"는 유일한 단서다. 임계 20%·최소 5건은 실측 기준
    # (07-31 재료_아이템 런: 해소 2/15 = 13% 인데 아무 경고 없이 완주 → 확신도 항목 18건 불필요 감점).
    XW=$("$NODE" -e "try{const c=JSON.parse(require('fs').readFileSync('$SPEC/brain_crossref.json','utf8'));const it=c.items||[];const n=it.length;const r=it.filter(x=>x.branch!=='keep').length;process.stdout.write(n>=5&&r*5<n?(r+'/'+n):'')}catch(e){process.stdout.write('')}" 2>/dev/null)
    # 2026-08-23: 사전 게이트가 '색인 부재/이름 오류/STALE' 를 이미 걸러내므로, 여기까지 온 저해소는
    # 색인 문제가 아니라 질의·문서 쪽이다. 원인 후보에서 색인을 뺀다(오진 유도 방지).
    [[ -n "$XW" ]] && log "[STEP 2-대조][경고] 해소 $XW — 20% 미만. 색인은 게이트 통과했으므로 질의 헛돔(제목형 질의가 메타데이터 헤더 청크만 물어옴) 또는 원문 미수록 의심. tc-대조.md §1.5 ⓑ 내용어 질의 확인"
  else
    log "[STEP 2-대조] 산출 없음 — 뇌 미적중/미탑재로 간주(비차단, 현행 동작)"
  fi
else
  log "[STEP 2-대조] 스킵 (crossref_brain=$CROSSREF)"
fi
# 전개기 완전성 게이트 (결정론 floor) — candidates.json 있을 때만, 비차단(advisory)
GATE_LINE="- (전개기 게이트 미산출 — candidates.json 없음)"
if [[ -f "$SPEC/candidates.json" ]]; then
  "$NODE" "$UTIL/expander/coverage_gate.js" "$SPEC/candidates.json" "$SPEC/tc_design.md" \
    --out "$SPEC/coverage_gaps.json" >>"$CHAIN_LOG" 2>&1 \
    || log "[STEP 2][경고] coverage_gate 실패 — 비차단 계속"
  GATE_LINE="- 전개기 완전성 게이트: $SPEC/coverage_gaps.json (gaps = 결정론 바닥 미충족 잠재 누락 — 각 건 원문 대비 확인 후 케이스 추가(HIGH) 또는 근거 기각(⊘). C-12 1:1 매핑표 기계 사전 패스)"
fi
# 이미지 마커 감사 (2026-09-11 신설 · 결정론 · 비차단)
#   확신도 R2(-20)는 기획서에 그림이 몇 장인지가 아니라 **설계기가 `[이미지 참조 필요]` 마커를
#   달았는지**에만 반응한다 (실측 94스펙: r(마커,R2)=0.845 vs r(이미지,R2)=0.197).
#   같은 Confluence 402948225 를 두 번 돌린 대조쌍 — v1 이미지 0/마커 17/R2 80%,
#   v2 이미지 37/마커 0/R2 0% — 로 마커가 실물과 무관하게 붙는 것이 확인됐다.
#   전수 104건 중 34건(33%)이 어긋난다. 고치지는 않고 검수자에게 사실만 넘긴다.
IMG_LINE=""
"$NODE" "$PROJECT_ROOT/tc-team/lib/design_image_marker_audit.js" "$SPEC" --quiet >/dev/null 2>&1
IMG_RC=$?
IMG_JSON="$SPEC/design_image_marker_audit.json"
if [[ $IMG_RC -eq 3 ]]; then
  IMG_V=$(grep -o '"verdict": "[a-z]*"' "$IMG_JSON" 2>/dev/null | head -1 | sed 's/.*"\([a-z]*\)"$/\1/')
  IMG_N=$(grep -o '"images": [0-9]*' "$IMG_JSON" 2>/dev/null | head -1 | grep -o '[0-9]*')
  IMG_M=$(grep -o '"markers": [0-9]*' "$IMG_JSON" 2>/dev/null | head -1 | grep -o '[0-9]*')
  if [[ "$IMG_V" == "miss" ]]; then
    IMG_LINE="- ⚠ 이미지 마커 감사(miss): 기획서 이미지 ${IMG_N}장인데 설계 마커 0건 ($IMG_JSON). ⚠ 이미지 수는 트리거일 뿐 근거가 아니다 — 판정은 「그 소분류의 기대결과가 텍스트만으로 서는가」로만 한다. 스트링·수치가 본문에 있으면 이미지가 많아도 마커 불요, 색·아이콘 모양이 기대결과에 들어갈 때만 단다. 확인하고 불요로 판단했으면 그 사실을 보고서에 남길 것(침묵 금지). 마커가 없으면 그림으로만 판정되는 화면이어도 QA 메모에 「그림 대조」 지침이 안 나온다(R2 는 2026-09-11부터 점수 0 · 표시 전용). 규칙 SSoT=tc-설계검수.md '이미지 마커 감사 연동'"
  else
    IMG_LINE="- ⚠ 이미지 마커 감사(ghost): 기획서 이미지 0장인데 설계 마커 ${IMG_M}건 ($IMG_JSON). 근거 없이 해당 소분류 전 항목 메모에 「그림 대조」 지침이 붙는다(점수 영향 없음) — 원문에서 마커 근거를 확인하고 없으면 마커 제거를 지적할 것. 규칙 SSoT=tc-설계검수.md '이미지 마커 감사 연동'"
  fi
  log "[STEP 2] 이미지 마커 감사: $IMG_V (이미지 ${IMG_N} · 마커 ${IMG_M})"
else
  log "[STEP 2] 이미지 마커 감사: 어긋남 없음 (rc=$IMG_RC)"
fi
audit_design_evidence "STEP 2-근거감사"
log "[STEP 2] 설계검수 시작"
HANDOFF="## HANDOFF
- 기능명: $FEAT
- specs 경로: $SPEC
- 분석 파일: $SPEC/analysis.md
- 설계 파일: $SPEC/tc_design.md
- 기획서 원문 파일: $SPEC/confluence_raw.md
$GATE_LINE
$IMG_LINE
- MYGAME 대조 결과: $SPEC/brain_crossref.json (있으면 소비 — discover→C-05/C-12 커버리지 분모 포함, apply/locate→중복 재지적 금지. 없으면 현행대로. 규칙 SSoT=tc-설계검수.md 'MYGAME 대조 연동')
- 설정값 전달·근거 검토 위치: $SPEC/design_evidence_audit.json — C-06 명시값 대조와 C-16 근거 구분 검수에 소비. HIGH는 수정 대상, REVIEW는 원문·이미지·현재 승인 근거로 판단. 기계 일치를 기획·픽셀 검증 PASS로 보고하지 말 것.
- ⚠ C-05 분모 완전성 교차 시 tc-학습.md P-18·P-19·P-20·P-22·P-23·**P-25·P-26·P-29**로 원문 대비 누락 확인."
# 역할 표시 TCTEAM_LLM_ROLE=review — Codex 엔진만 읽는다(설계검수도 Sol · run_agent_codex.py REVIEW_MODEL · 2026-11-19 오너 결정 「검수도 Sol 적용」).
#   근거 = 같은 설계를 두 검수로 돌린 비교(Luna 이슈 1 · Sol 19 — tc-team/docs/backlog.md). Claude 엔진은 이 변수를 안 읽는다. 되돌리기 = TCTEAM_CODEX_REVIEW_MODEL=gpt-6-luna
bash "$GUARD" "$SPEC/step_result.json" -- bash -c "
RUNAGENT_DEBUG_FILE='$SPEC/step2_debug.log' TCTEAM_LLM_ROLE=review bash '$RETRY' '$SPEC/step2_stderr.log' -- \
bash '$RUNAGENT' $CLI_BASE --model sonnet --agent tc-team-설계검수 \"\$0\"" "$HANDOFF" >>"$CHAIN_LOG" 2>&1
rc=$?
[[ $rc -eq 10 ]] && stop_auth "STEP 2"
[[ $rc -eq 11 ]] && stop_quota "STEP 2"
[[ $rc -eq 12 ]] && stop_attempts "STEP 2 silent exit 3회"
[[ $rc -eq 0 ]] || { log "[STEP 2] 호출 실패 rc=$rc — 과거 success JSON 재사용 금지"; exit "$rc"; }
[[ "$(check_step 2)" == "ok" ]] || { log "[STEP 2] 실패"; exit 1; }
NEEDS_FIX=$("$NODE" -e "const r=JSON.parse(require('fs').readFileSync('$SPEC/step_result.json','utf8'));const nf=(r.needs_fix??(r.review&&r.review.needs_fix)??(r.step2_review&&r.step2_review.needs_fix));console.log(nf===true?'1':'0')")
GAP=$("$NODE" -e "const r=JSON.parse(require('fs').readFileSync('$SPEC/step_result.json','utf8'));const g=(r.analysis_gap??(r.review&&r.review.analysis_gap)??(r.step2_review&&r.step2_review.analysis_gap));console.log(Number(g)||0)")
[[ "$GAP" =~ ^[0-9]+$ ]] || { log "[STEP 2][경고] analysis_gap 추출 실패(GAP='$GAP') — 0 으로 간주(모델 강등)"; GAP=0; }
# 대조 결정론 OR: apply(approved:true) 또는 discover ≥1 → needs_fix 강제 (검수 LLM 누락 방지). locate/keep은 트리거 아님.
if [[ -f "$SPEC/brain_crossref.json" ]]; then
  XFIX=$("$NODE" -e "try{const c=JSON.parse(require('fs').readFileSync('$SPEC/brain_crossref.json','utf8'));const it=c.items||[];const ap=it.filter(x=>x.branch==='apply'&&x.approved===true).length;const di=it.filter(x=>x.branch==='discover').length+(c.discovered||[]).length;process.stdout.write((ap+di)>0?'1':'0')}catch(e){process.stdout.write('0')}" 2>/dev/null)
  if [[ "$XFIX" == "1" && "$NEEDS_FIX" != "1" ]]; then NEEDS_FIX=1; log "[STEP 2-대조] apply(approved)/discover ≥1 → needs_fix=1 강제 (STEP3 반영)"; fi
fi
if [[ "$EVIDENCE_HIGH" -gt 0 && "$NEEDS_FIX" != "1" ]]; then
  NEEDS_FIX=1
  log "[STEP 2-근거감사] 명시값 불일치 HIGH≥1 → needs_fix=1 강제 (기존 STEP3 반영)"
fi
log "[STEP 2] 완료 — needs_fix=$NEEDS_FIX analysis_gap=$GAP"
fi

# ── STEP 3 설계수정 (조건부) ──────────────────────────────────────────────────
run_step3() { # $1=모드 라벨 (review|blocker)
  local mode="$1"
  # review: 직전 STEP 2 success 복제 (prev=2) / blocker: 직전 STEP 4가 fail이므로 복제·정체성 대조 대상 아님 (prev 생략)
  # L4-F11: prev=2 하드코딩이 blocker 재진입에서 step=4 fail과 충돌 → transition CRITICAL 정지 (2026-06-12 v5 실전 적발)
  local prev=2; [[ "$mode" == "blocker" ]] && prev=""
  do_transition design_fixing 0 "$prev"
  local model_args=(--model sonnet)
  [[ "$GAP" -gt 0 ]] && model_args=(--model opus --effort max)
  log "[STEP 3] 설계수정 시작 (mode=$mode, model=${model_args[1]}, 출력 상한 $DESIGNER_MAX_OUT)"
  HANDOFF="## HANDOFF
- 기능명: $FEAT
- STEP: 3 (step_result.json의 step 필드에 그대로 기재)
- 기획서 원문 파일: $SPEC/confluence_raw.md
- specs 경로: $SPEC
- 검수 보고서: $SPEC/design_review.md
- 설정값 전달·근거 감사: $SPEC/design_evidence_audit.json — HIGH를 현재 승인 근거/분석/설계와 대조해 수정. REVIEW·예시·복수값·단위 불명확은 임의 확정하지 말고 C-16대로 처리. 승인 note의 로컬 관측을 운영 정책으로 확대하지 말 것.
- MYGAME 대조 결과: $SPEC/brain_crossref.json (있으면 직접 소비) — apply(approved:true)→커버리지 매핑표에 확정 규칙+출처, discover→TC 후보 추가. approved:false·locate·keep은 업무확인 블록 유지(설계 변경 아님). 규칙 SSoT=tc-대조.md §3. 분석누락 아닌 설계보강이라 sonnet.
- 직변환 차단 보고서: $SPEC/conversion_blocker.json (존재 시 최우선 — 차단 항목 외과 수정)
- 아이템 실명 사전: $SPEC/item_dict.json (있으면 소비 — 재현스탭을 고칠 때 아이템 실명 병기 유지. 규칙 SSoT=tc-설계.md §아이템 실명 병기)

## 작업 지시
design_review.md 이슈(존재 시) + MYGAME 대조 결과(apply/discover, 존재 시) + conversion_blocker.json 차단(존재 시) 반영하여 analysis.md/tc_design.md 외과 수정.
수정 후 직변환 사전 게이트(tc-설계.md Step 11.5) 재실행 — exit 0 필수 (배분표 3자 동치 재계산).
$DRIVE_STEP3"
  bash "$GUARD" "$SPEC/step_result.json" -- bash -c "
CLAUDE_CODE_MAX_OUTPUT_TOKENS='$DESIGNER_MAX_OUT' RUNAGENT_DEBUG_FILE='$SPEC/step3_debug.log' bash '$RETRY' '$SPEC/step3_stderr.log' -- \
bash '$RUNAGENT' $CLI_BASE ${model_args[*]} --agent tc-team-designer \"\$0\"" "$HANDOFF" >>"$CHAIN_LOG" 2>&1
  local rc=$?
  [[ $rc -eq 10 ]] && stop_auth "STEP 3"
  [[ $rc -eq 11 ]] && stop_quota "STEP 3"
  [[ $rc -eq 12 ]] && stop_attempts "STEP 3 silent exit 3회"
  [[ $rc -eq 0 ]] || { log "[STEP 3] 호출 실패 rc=$rc — 과거 success JSON 재사용 금지"; exit "$rc"; }
  [[ "$(check_step 3)" == "ok" ]] || { log "[STEP 3] 실패"; exit 1; }
  handoff_md "$SPEC/tc_design.md" 2048 "## " || stop_integrity "STEP 3 인수게이트 — tc_design.md (수정 중 절단)"
  log "[STEP 3] 완료"
}
PREV_FOR_4=2
if [[ $START -le 2 && "$NEEDS_FIX" == "1" ]]; then run_step3 review; PREV_FOR_4=3; fi
# 재개 진입점: step3-blocker → STEP 3(blocker 모드) 선실행 / step4 직행 시 직전 설계 STEP 자동 판별
if [[ $START -eq 3 ]]; then GAP=0; run_step3 blocker; PREV_FOR_4=3; fi
if [[ $START -eq 4 && -f "$SPEC/step3_result.json" ]]; then PREV_FOR_4=3; fi

# ── locate/apply(외부) 출처 주입 (결정론·멱등, 2026-06 배선 보강 / 2026-07-12 적대리뷰 #9) ──
# needs_fix 와 무관하게(=STEP 3가 안 돌아도) locate·apply(approved:false) 위치·출처를 tc_design 에 삽입.
# 이전엔 locate-only 런에서 대조 산출물이 설계에 전혀 반영 안 돼 '완료 locate=N' 로그만 남던 문제(#9).
if [[ -f "$SPEC/brain_crossref.json" ]]; then
  "$NODE" "$UTIL/crossref_annotate.js" "$SPEC/brain_crossref.json" "$SPEC/tc_design.md" >>"$CHAIN_LOG" 2>&1 \
    || log "[STEP 3.5-대조주입][경고] crossref_annotate 실패 — 비차단"
fi

if [[ $START -le 4 ]]; then
  audit_design_evidence "S1-최종근거감사"
  erc=$?
  [[ $erc -eq 0 ]] || stop_integrity "S1 최종 설정값 불일치 잔존 — design_evidence_audit.json 확인"
fi

log "[S1-ONLY] 설계 구간(STEP 1~3.5) 완료 — tc-v3 콜드런용 조기 종료"
exit 0
