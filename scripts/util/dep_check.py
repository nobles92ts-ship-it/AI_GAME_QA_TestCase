#!/usr/bin/env python3
"""dep_check.py — Agent/Skill dependency graph verification (v2).

github-repo 스킬 STEP 1.5 / STEP 8 의 단일 소스 검증 스크립트.
"관계 기반 검증": 각 에이전트·스킬·스크립트가 참조하는 다른 파일이
staging 안에 전부 존재하는지 확인한다. 1건이라도 누락이면 exit 1.

v1 대비 추가 (2026-06-14, 검증 사고 재발 방지):
  - [CRITICAL] `--agent <name>` (확장자 없는 CLI 플래그) → agents/<name>.md 매핑 검사.
    v1 정규식은 .md|.py|.js|.json 확장자를 강제해 run-agent.sh의 --agent 호출을
    전혀 못 잡았다 → 신규 에이전트(예: tc-리뷰1수정1-v2) 누락이 [PASS]로 통과,
    2026-04-15 tc-분석.md 누락 사건과 동형 재발. 본 검사가 그 사각을 막는다.
  - [HIGH] .gs 동반 파일 검사: deploy_appscript.js 등이 path.join(__dirname, '...gs')
    또는 appscript/<name>.gs 로 부르는 동반 파일을 staging 존재 강제.
  - .gs / .gas 를 스캔·인덱싱 확장자에 포함.

v3 (2026-08-23, 오탐 97건 전수 분류 후 수정):
  이 스크립트는 **이미 정상 배포된 트리(v4.1.1·v4.2.0)에도 `⛔ STOP` 을 내고 있었다.**
  97건을 전수 분류하니 진짜 누락은 0건이었다 — STEP 1.5 를 문자 그대로 따르면 매 퍼블리시가
  무조건 막히고, 그러면 사람이 이 게이트를 건너뛰기 시작한다(= 게이트가 없는 것과 같다).
  오탐이 게이트를 죽인다. 분류와 조치:
    A. `$WORK/…` 77건 — 런 중 생성되는 작업 산출물   → RUNTIME_VAR_ROOTS 에 $WORK 추가
    B. `{W}/…`     7건 — 워크플로 JS 템플릿의 같은 것 → 동上
    C. `…/team/tc_config.json` 2건 — gitignore 대상 + `.example` 동봉 → .gitignore 반영 + .example 인정
    D. `{WORK_ROOT}\…` 3건 — 레포 **밖** 사용자 환경 경로 → FAIL 아닌 WARN 으로 분리
    F. CHANGELOG 3건 — **역사 기록**(그 버전 시점엔 실재) → CHANGELOG 는 경로 검사 면제
       + `구 v2 체인 …` 주석 1건 → DEPRECATION_RE 에 레거시 표현 추가
  ⚠ 추가로 `refs[:5]` + "+N more" 의 **silent cap 을 제거**했다(`--all` 없이도 기본 20건까지,
    잘릴 때는 몇 건이 안 보이는지 명시). 스킬 자신의 "No silent caps" 원칙과 어긋나 있었다.

사용법:
    python dep_check.py [staging_root] [--all]   # 기본값 = 현재 디렉토리
      --all : 누락 목록을 자르지 않고 전건 출력
"""
import re
import sys
from pathlib import Path
from fnmatch import fnmatch
from collections import defaultdict

# Windows 콘솔(cp949)에서도 한글/유니코드 출력이 깨지지 않게 stdout을 UTF-8로 강제
try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except (AttributeError, ValueError):
    pass

_ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
SHOW_ALL = '--all' in sys.argv[1:]
STAGING = Path(_ARGS[0] if _ARGS else ".").resolve()
CAP = 10**9 if SHOW_ALL else 20

# 참조를 스캔할 소스 파일 확장자
SCAN_EXTENSIONS = ('.md', '.js', '.cjs', '.mjs', '.py', '.sh', '.ps1', '.gs')
# staging 의 "존재하는 파일" 집합을 만들 때 인덱싱할 확장자 (.template = 셋업이 생성하는 설정의 원본)
INDEX_EXTENSIONS = SCAN_EXTENSIONS + ('.json', '.html', '.gas', '.template')

# 경로형 참조 추출 패턴 (확장자 있는 참조)
# ⚠ 확장자 alternation 은 긴 것 우선(json|js, mjs|js) — 'js' 가 먼저면 .json/.mjs 가 잘린다
# ⚠ sh/ps1/mjs 는 2026-07-30 추가 — 빠져 있던 6주간 docs/SETUP.md 의 존재하지 않는
#   preflight 스크립트(.ps1)와 install(.mjs) 지시를 못 잡았다(QA 항목 14가 있었는데도
#   기계가 침묵 → 수동 체크가 스킵되며 v3.1.0 릴리스를 통과, 07-29 발견).
#   (주석에 풀경로를 쓰면 이 스캐너가 자기 주석을 누락 참조로 잡는다 — 일부러 깨서 표기)
_EXT = r'(cjs|mjs|md|py|json|js|html|gs|sh|ps1)'
PATH_PATTERNS = [
    # 절대 Windows/Unix 경로. (?<![A-Za-z]) 로 'https:' 의 s: 가 드라이브로 오인되는 것 방지
    re.compile(r'(?<![A-Za-z])[A-Z]:[/\\][\w\-\\/\.가-힣]+\.' + _EXT, re.IGNORECASE),
    # git-bash 형 드라이브 경로 /c/Users/... 도 포착
    re.compile(r'/[a-z]/[\w\-/\.가-힣]+\.' + _EXT, re.IGNORECASE),
    # 플레이스홀더 경유 ({CLAUDE_HOME}/..., $UTIL/...)
    re.compile(r'[{$][A-Z_]+[}]?[/\\][\w\-\\/\.가-힣]+\.' + _EXT, re.IGNORECASE),
    # 레포 내부 상대 경로
    # tc-team-v2 가 tc-team 보다 먼저 (접두 관계 — 짧은 쪽이 먼저면 -v2 경로가 잘린다)
    re.compile(r'\b(skills|agents|commands|scripts|tc-team-v2|tc-team-ai|tc-team|tc-ai|docs|appscript)/[\w\-\\/\.가-힣]+\.' + _EXT, re.IGNORECASE),
]

# [CRITICAL] --agent <name> : 확장자 없는 에이전트 참조 → agents/<name>.md 요구
AGENT_FLAG_PATTERN = re.compile(r'--agent[=\s]+["\']?([A-Za-z0-9가-힣_][A-Za-z0-9가-힣_\-]*)')
# 모델명이 --agent 자리에 잘못 매칭되는 것을 막는 가드 (claude-sonnet-4, gpt-4o 등은 하이픈을 포함하므로 '-' 검사로는 못 거른다)
MODEL_PREFIXES = ('claude', 'gpt', 'sonnet', 'haiku', 'opus', 'gemini', 'gemma', 'llama', 'o1', 'o3', 'mistral')


def looks_like_agent(name):
    """실제 에이전트 네이밍 규칙(tc-/qa- 접두 또는 -v<digit> 접미)만 통과. 모델명/플레이스홀더 제외."""
    low = name.lower()
    if low.startswith(MODEL_PREFIXES):
        return False
    return name.startswith(('tc-', 'qa-')) or bool(re.search(r'-v\d', name))

# [HIGH] node 스크립트가 path.join(__dirname, '...gs|json|js') 로 부르는 동반 파일
COMPANION_PATTERN = re.compile(r"""['"]([\w\-./가-힣]+\.(?:gs|json|js))['"]""", re.IGNORECASE)

# 런타임 생성·gitignore 대상이라 배포물이 아닌 참조(오탐) — 검사 제외
# ⚠ $WORK / {W} 는 v3 에서 추가. 파이프라인의 **작업 폴더**(런 중 생성되는 중간 산출물:
#   slices.json·s3_ranges.json·dup_report.json·item_cite_report.json …)를 가리키는데
#   빠져 있어서 **오탐 97건 중 84건(87%)이 여기서 나왔다.** 배포물이 아니라 런 산출물이다.
RUNTIME_VAR_ROOTS = ('$SPEC', '${SPEC}', '$TEAM', '${TEAM}', '$STATE', '${STATE}',
                     '$STATUS', '${STATUS}', '$SNAP', '${SNAP}',
                     '$WORK', '${WORK}', '{W}', '${W}',
                     '$FEATURE_NAME', '${FEATURE_NAME}', '$FEAT', '${FEAT}', '$TAB', '${TAB}')
RUNTIME_PATH_SUBSTR = ('team/state', 'team/status', 'team/specs', 'team/batch_config',
                       'team/history', '/specs/', '_snapshot', 'tc_after_fix',
                       'confluence_raw', 'sheet_info', 'learned_patterns')

# 레포 **밖**(사용자 작업 루트) 참조 — 클론한 사람에겐 없는 게 정상이라 FAIL 이 아니다.
# 다만 공개 문서가 따라갈 수 없는 링크를 들고 있다는 뜻이므로 **WARN 으로 보고**한다(묵살 아님).
OUTSIDE_REPO_ROOTS = ('{WORK_ROOT}', '$WORK_ROOT', '${WORK_ROOT}')

# 역사 기록물 — 그 버전 시점엔 실재했던 파일을 언급하는 게 정상이다. 경로 참조 검사 면제.
HISTORY_SOURCES = ('CHANGELOG.md',)

# 같은 줄에서 "이 파일은 폐기/삭제/구버전"임을 명시하면 누락 참조로 보지 않는다(죽은 포인터 안내문)
# ⚠ `구 v2 체인 …` 처럼 **어느 버전의 것인지 밝힌 회고 주석**도 여기 포함(v3) — 사고 원인을 적어 둔
#   주석까지 누락으로 잡으면 "주석을 지우는" 잘못된 방향으로 사람을 민다.
DEPRECATION_RE = re.compile(
    r'폐기|deprecated|참조\s*금지|죽은\s*포인터|삭제됨|removed|더 이상 사용'
    r'|구\s*v\d|레거시|legacy|이전\s*버전|구버전',
    re.IGNORECASE)


# 주석 안의 **예시·표본** 경로 — 실재하지 않는 것이 정상이다(린터가 "이런 걸 잡는다"고 적어 둔 샘플,
# 과거에 적발된 파일을 나열한 회고 주석). CHANGELOG 면제(HISTORY_SOURCES)와 같은 부류다.
# ⚠ **주석 줄 + 예시 표지어**가 둘 다 있을 때만 면제한다. 한쪽만으로 풀면 코드 주석의 진짜
#   의존성 안내(예시: `// node scripts/util/foo.js 를 먼저 돌린다`)까지 통째로 눈이 멀어진다.
#   근거: 2026-09-04 doc_reality_lint.js 의 `tc-team/lib/없는파일.js`(양성 표본)·
#   `agents/tc-updater.md`(2026-06-10 적발 이력) 2건이 [FAIL] 을 내며 STEP 1.5 를 막았다.
COMMENT_LINE_RE = re.compile(r'^\s*(//|#|\*|/\*|<!--)')
EXAMPLE_RE = re.compile(
    r'예시|샘플|sample|표본|없는파일|존재하지\s*않는|가상의|e\.g\.|적발',
    re.IGNORECASE)


def is_comment_example(line):
    """주석 줄이면서 예시·표본임을 밝힌 줄인가."""
    return bool(COMMENT_LINE_RE.match(line)) and bool(EXAMPLE_RE.search(line))


# 테스트(*.test.js)가 **스스로 만드는 샌드박스**의 경로 — 절대경로(`C:/x/hooks/…`·`/x/…`)나
# 템플릿 변수(`${spec}/…`·`${CLAUDE_PLUGIN_ROOT}/…`)로 시작한다. 레포에 있어야 할 파일이 아니라 테스트 재료다.
# ⚠ **상대경로는 그대로 검사한다** — `fixtures/…`·`../lib/…` 는 진짜 의존성이다(빠지면 클론에서 테스트가 죽는다).
# 근거: 2026-09-28 runagent_isolate.test.js(가짜 설정 트리 11건)·s1_crossref_cwd.test.js(`${spec}`)가 [FAIL] 로 게이트를 막았다.
TEST_SOURCE_RE = re.compile(r'(^|/)test/.+\.test\.js$')
TEST_SANDBOX_REF_RE = re.compile(r'^([A-Za-z]:[/\\]|/|\$?\{)')

# [HIGH] 확장자 없는 상대 require — `require('./tc_utilities')`. 위 PATH_PATTERNS 는 **확장자 붙은 경로만** 봐서
# 이걸 못 잡았다. 2026-09-28 실증: 발행본 apply_format_tab.js 가 맨 위에서 ./tc_utilities 를 부르는데 그 파일이
# v4.3.3 부터 없었다 = 클론한 사람의 S6(시트 쓰기)가 모듈 로드에서 죽었다. 잡은 건 테스트 1건이었다.
REQUIRE_REL_PATTERN = re.compile(r"""require\(\s*['"](\.{1,2}/[^'"]+)['"]\s*\)""")
IMPORT_REL_PATTERN = re.compile(r"""(?:\bfrom\s+|\bimport\s*(?:\(\s*)?)['"](\.{1,2}/[^'"]+)['"]""")
REQUIRE_EXTS = ('', '.js', '.json', '.cjs', '.mjs', '/index.js')


def load_gitignore_rules():
    """staging 의 .gitignore 규칙 → (정확이름 집합, 글로브 목록).

    `jira_config.json` · `team/tc_config.json` 처럼 **일부러 안 올리는** 설정 파일을
    참조하는 건 정상이다(코드가 "없으면 이렇게 만들라"고 안내한다).
    목록을 스크립트에 박으면 새 설정이 생길 때마다 오탐이 되살아나므로 .gitignore 를 정본으로 읽는다.

    ⚠ 글로브를 반드시 함께 본다 (2026-08-23). 처음엔 이름만 비교했는데, .gitignore 가
      개별 이름 나열(`jira_config.json`)에서 글로브(`*_config.json`)로 바뀌자 같은 참조가
      곧바로 누락으로 뒤집혔다 — 방어는 더 넓어졌는데 검사기는 더 좁게 본 것이다.
    """
    names, globs = set(), []
    gi = STAGING / '.gitignore'
    if not gi.exists():
        return names, globs
    for line in gi.read_text(encoding='utf-8', errors='ignore').splitlines():
        line = line.strip()
        if not line or line.startswith('#') or line.startswith('!'):
            continue
        line = line.rstrip('/')
        if any(ch in line for ch in '*?['):
            globs.append(line)
            globs.append(Path(line).name)
        else:
            names.add(line)
            names.add(Path(line).name)
    return names, globs


def is_ignored(basename, stripped, names, globs):
    """참조가 .gitignore 로 일부러 빠진 파일인가 (이름 일치 또는 글로브 일치)."""
    if basename in names or stripped in names:
        return True
    return any(fnmatch(basename, g) or fnmatch(stripped, g) for g in globs)


def line_of(text, pos):
    """text 에서 pos 가 속한 줄 문자열."""
    start = text.rfind('\n', 0, pos) + 1
    end = text.find('\n', pos)
    return text[start: end if end != -1 else len(text)]


def is_runtime_ref(ref):
    """specs/state 등 런타임에 생성되어 레포에 올라가지 않는(gitignore) 참조, 또는 URL이면 True → 검사 스킵."""
    if '://' in ref:                      # http(s):// 등 URL (배지·문서 링크) 오탐 방지
        return True
    if ref.startswith(RUNTIME_VAR_ROOTS):
        return True
    norm = ref.replace('\\', '/').lower()
    return any(s in norm for s in RUNTIME_PATH_SUBSTR)


def build_existing_index():
    """staging 내 실제 파일 집합 (rel-posix 경로 + basename 양쪽)."""
    existing = set()
    for ext in INDEX_EXTENSIONS:
        for p in STAGING.rglob(f'*{ext}'):
            if '.git' in p.parts or 'node_modules' in p.parts:
                continue
            existing.add(p.relative_to(STAGING).as_posix())
            existing.add(p.name)
    return existing


def normalize_ref(ref):
    """참조 문자열을 staging 상대경로 후보로 정규화."""
    # 정규식 리터럴 안의 경로 — `$TCTEAM\/scripts\/crossref_delta\.sh` (테스트가 체인 배선을 검사할 때 쓴다).
    # `\/` 는 Windows 경로에 나오지 않는 조합이라 이게 정규식이라는 판별식이 된다. 이때만 이스케이프를 푼다
    # (조건 없이 풀면 `{CLAUDE_HOME}\...` 의 `\.` 까지 먹어 진짜 경로가 뭉개진다).
    # 2026-09-18: 이 오탐 1건이 `⛔ STOP` 을 내 게이트를 막고 있었다 — 오탐은 게이트를 죽인다.
    if r'\/' in ref:
        ref = ref.replace('\\', '')
    basename = Path(ref).name
    stripped = re.sub(r'^[{$][A-Z_]+[}]?[/\\]', '', ref)
    stripped = re.sub(
        r'^[A-Z]:[/\\][\w\-\\\.]+?[/\\](?=(agents|skills|scripts|tc-team-v2|tc-team-ai|tc-team|tc-ai|docs|appscript|commands))',
        '', stripped, flags=re.IGNORECASE)
    stripped = re.sub(r'^/[a-z]/[\w\-/\.]+?/(?=(agents|skills|scripts|tc-team-v2|tc-team-ai|tc-team|tc-ai|docs|appscript|commands))',
                      '', stripped, flags=re.IGNORECASE)
    stripped = stripped.replace('\\', '/')
    return basename, stripped


def main():
    if not STAGING.exists():
        print(f"[FAIL] staging 경로가 없음: {STAGING}")
        sys.exit(1)

    existing = build_existing_index()
    ig_names, ig_globs = load_gitignore_rules()   # .gitignore 가 일부러 뺀 설정 파일 — 참조해도 정상
    # agents/ 에 실제 존재하는 에이전트 stem 집합 (basename 없는 이름)
    agent_files = {p.stem for p in STAGING.rglob('agents/*.md')}

    outside_refs = defaultdict(list)      # 레포 밖(사용자 환경) 참조 — WARN
    missing_refs = defaultdict(list)      # 경로형 참조 누락
    missing_agents = defaultdict(set)     # --agent <name> 인데 agents/<name>.md 없음
    missing_companions = defaultdict(set)  # node 동반 파일(.gs 등) 누락

    for ext in SCAN_EXTENSIONS:
        for source in STAGING.rglob(f'*{ext}'):
            if '.git' in source.parts or 'node_modules' in source.parts:
                continue
            try:
                text = source.read_text(encoding='utf-8')
            except (UnicodeDecodeError, OSError):
                continue
            src_rel = source.relative_to(STAGING).as_posix()

            # 1) 경로형 참조
            #    CHANGELOG 등 역사 기록물은 면제 — 그 버전 시점엔 실재했던 파일이다.
            if src_rel not in HISTORY_SOURCES:
                for pattern in PATH_PATTERNS:
                    for m in pattern.finditer(text):
                        ref = m.group(0)
                        if is_runtime_ref(ref):   # specs/state/work 등 런타임 산출물 오탐 제외
                            continue
                        if TEST_SOURCE_RE.search(src_rel) and TEST_SANDBOX_REF_RE.match(ref):
                            continue              # 테스트가 만드는 샌드박스 경로(위 주석)
                        ref_line = line_of(text, m.start())
                        if DEPRECATION_RE.search(ref_line):  # "폐기됨" 안내문 내 죽은 포인터
                            continue
                        if is_comment_example(ref_line):     # 주석 속 예시·양성 표본 경로
                            continue
                        basename, stripped = normalize_ref(ref)
                        # 셋업이 .template/.example 에서 생성하는 설정 파일은 원본 존재로 충족
                        if (basename in existing or stripped in existing
                                or f'{basename}.template' in existing
                                or f'{basename}.example' in existing):
                            continue
                        # .gitignore 가 일부러 뺀 설정 파일 참조는 정상(코드가 생성법을 안내한다)
                        if is_ignored(basename, stripped, ig_names, ig_globs):
                            continue
                        if ref.startswith(OUTSIDE_REPO_ROOTS):   # 레포 밖 = WARN
                            outside_refs[src_rel].append(ref)
                            continue
                        missing_refs[src_rel].append(ref)

            # 1b) [HIGH] 확장자 없는 상대 require — 파일 기준으로 풀어서 실재하는지 본다
            if source.suffix in ('.js', '.cjs', '.mjs'):
                for m in IMPORT_REL_PATTERN.finditer(text):
                    if not (source.parent / m.group(1)).is_file():
                        missing_refs[src_rel].append(f"import '{m.group(1)}'")
                for m in REQUIRE_REL_PATTERN.finditer(text):
                    base = (source.parent / m.group(1)).resolve()
                    if not any(Path(str(base) + e).is_file() for e in REQUIRE_EXTS):
                        missing_refs[src_rel].append(f"require('{m.group(1)}')")

            # 2) [CRITICAL] --agent <name> 매핑
            #    역사 기록물(CHANGELOG)은 면제 — 경로 검사와 같은 이유(그 버전 시점엔 실재한 에이전트다).
            #    2026-09-28: v4.3.4 항목이 「은퇴한 tc-writer-v2 를 예시로 들던 문서를 고쳤다」고 적은 것이 [FAIL] 이 됐다.
            for m in (AGENT_FLAG_PATTERN.finditer(text) if src_rel not in HISTORY_SOURCES else ()):
                name = m.group(1)
                # 플레이스홀더(<에이전트명>)·모델명(claude-sonnet-4 등) 방어
                if not looks_like_agent(name):
                    continue
                # 뇌 검색기(brain_search)에 넘기는 호출자 꼬리표 플래그는 에이전트 호출이 아니다(2026-11-13 tc-대조.md).
                ls = text.rfind('\n', 0, m.start()) + 1
                le = text.find('\n', m.end())
                if 'brain_search' in text[ls:le if le >= 0 else len(text)]:
                    continue
                if name not in agent_files and f'agents/{name}.md' not in existing:
                    missing_agents[src_rel].add(name)

            # 3) [HIGH] .gs 동반 파일 (deploy_appscript.js 등)
            if source.suffix == '.js' and ('__dirname' in text or 'appscript' in text.lower()):
                for m in COMPANION_PATTERN.finditer(text):
                    cand = m.group(1)
                    if not cand.lower().endswith('.gs'):
                        continue  # .gs 동반만 강제 (js/json 오탐 방지)
                    basename = Path(cand).name
                    if basename in existing:
                        continue
                    missing_companions[src_rel].add(cand)

    total = (sum(len(v) for v in missing_refs.values())
             + sum(len(v) for v in missing_agents.values())
             + sum(len(v) for v in missing_companions.values()))
    n_outside = sum(len(v) for v in outside_refs.values())

    def emit_outside():
        """레포 밖 참조 — 클론한 사람이 따라갈 수 없는 링크. 차단하지 않되 반드시 보인다."""
        if not n_outside:
            return
        print(f"\n  ⚠ WARN — 레포 밖(사용자 작업 루트) 참조 {n_outside}건. "
              f"클론한 사람은 따라갈 수 없다 — 문서 링크면 정리 검토.")
        for src, refs in sorted(outside_refs.items()):
            print(f"    {src}")
            for ref in refs[:CAP]:
                print(f"      ↳ {ref}")
            if len(refs) > CAP:
                print(f"      ↳ … {len(refs) - CAP}건 더 (전건은 --all)")

    if total == 0:
        print("[PASS] No missing references found.")
        print(f"       scanned root: {STAGING}")
        print(f"       agents present: {sorted(agent_files)}")
        emit_outside()
        sys.exit(0)

    print(f"[FAIL] {total} missing references:\n")
    if missing_agents:
        print("  ■ 누락된 에이전트 (--agent <name> -> agents/<name>.md 없음) [CRITICAL]")
        for src, names in sorted(missing_agents.items()):
            print(f"    {src}")
            for n in sorted(names):
                print(f"      ↳ --agent {n}  →  agents/{n}.md 가 staging 에 없음")
    if missing_companions:
        print("  ■ 누락된 동반 파일 (.gs 등)")
        for src, cands in sorted(missing_companions.items()):
            print(f"    {src}")
            for c in sorted(cands):
                print(f"      ↳ {c}")
    if missing_refs:
        print("  ■ 누락된 경로 참조")
        for src, refs in sorted(missing_refs.items()):
            print(f"    {src}")
            for ref in refs[:CAP]:
                print(f"      ↳ {ref}")
            if len(refs) > CAP:
                print(f"      ↳ … {len(refs) - CAP}건 더 (전건은 --all)")

    emit_outside()
    print("\n⛔ STOP. 누락 파일을 staging 에 추가하거나 참조를 제거/수정 후 재검증.")
    sys.exit(1)


if __name__ == '__main__':
    main()
