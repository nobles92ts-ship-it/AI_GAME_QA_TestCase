# Codex에서 시작하기

먼저 사용자가 원하는 작업과 현재 열린 프로젝트를 확인한다. 아래에서 해당하는 경로 하나만 안내한다. 게임 이름을 명령어로 실행하지 않는다. 파일 경로는 사용자의 OS와 셸에 맞춰 확인한다.

## 사람용 TC가 이미 있다면

Codex에서 이 저장소를 열고 다음처럼 요청할 수 있다.

> skills/tc-ai/SKILL.md를 읽고 A게임 tc-ai 진행해줘. 게임 프로젝트는 지금 열어 둔 폴더야.

게임과 도구가 다른 폴더라면 게임 폴더를 명시한다. 도구 폴더에서 Node.js 20 이상과 `node tc-ai/tc.cjs --help`를 확인하고 `docs/TC_AI.md`의 첫 연결 절차를 따른다. 로컬 TC를 실행 준비하는 데 Claude 설치나 모델 선택은 필요 없다. 이미 등록된 스킬이 있으면 그 이름을 직접 사용해도 된다. 기본 설치기는 Codex에 스킬을 자동 등록하지 않는다.

## 기획서로 TC를 만들어야 한다면

> skills/tc-team/SKILL.md를 읽고 이 기획서로 사람용 TC를 만든 후 tc-ai로 이어서 진행해줘.

1. 현재 셸에서 Node.js 20 이상, npm, Bash, Python 3.10 이상, Codex CLI와 로그인 상태를 확인한다. Windows에서는 Git Bash를 사용할 수 있다. 설치되어 있는 항목은 건너뛴다. 토큰이나 계정 파일을 채팅으로 받지 않는다.
2. 기존 설치가 있다면 해당 프로젝트의 에이전트와 규칙을 사용한다. 없으면 아래처럼 전용 복제본과 새 비공개 폴더로 설정한다. 일반 설치는 Claude 홈에 파일을 쓰므로 아래 예시는 설치 명령에만 임시 HOME을 쓴다. 설정 경로를 옮기면 치환된 경로가 달라지므로 다시 설치한다.
3. 실행 전 `scripts/util/run_agent_codex.py`의 권한과 모델을 확인한다. 현재 하위 CLI는 사용자 설정과 규칙을 무시하고 전체 파일 접근과 자동 승인을 사용한다. 이 실행 방식이 허용된 격리 환경에서 검토한 입력으로만 사용한다. 허용되지 않으면 자동 생성을 보류하고 기존 TC를 받는다. 선택 대조 기능에 ctx_search가 필요할 때만 context-mode를 확인한다.

저장소 루트의 Bash에서 아래 블록을 사용한다. PRIVATE_HOME은 저장소 밖에 새로 준비한 전용 폴더의 절대 경로다. Windows에서는 드라이브 문자와 슬래시를 사용한다. MODEL은 해당 환경에서 사용 가능한 모델 이름이다. 두 값을 실제 환경에서 확인한 후 설정한다.

```bash
: "${PRIVATE_HOME:?Set a private setup directory}" "${MODEL:?Set a supported model}"
HOME="$PRIVATE_HOME" bash ./setup.sh --mode human
```

설치가 성공한 뒤 같은 셸에서 아래를 적용한다. 새 셸에서도 이 설정이 필요하다. 전체 시스템 환경변수는 바꾸지 않는다.

```bash
export CLAUDE_CONFIG_DIR="$PRIVATE_HOME/.claude"
export TCTEAM_RULES_DIR="$CLAUDE_CONFIG_DIR/skills/tc-team/rules"
export TCTEAM_ENGINE=codex TCTEAM_CODEX_MODEL="$MODEL"
test -s "$CLAUDE_CONFIG_DIR/agents/tc-team-designer.md" &&
test -d "$TCTEAM_RULES_DIR" &&
node tc-ai/tc.cjs --help
```

Python 실행 파일 이름이 python3이면 `export TCTEAM_PYTHON=python3`도 설정한다. 위 확인은 경로와 CLI를 점검한다. 모델 호출이나 게임 실측은 별도로 확인한다. 설치된 tc-team/SKILL.md의 S0에서 실제 기획서를 준비하고 시트를 지정하지 않았으면 로컬 모드로 진행한다. S5 성공 후 결과 파일을 그대로 tc-ai에 넘긴다. 시트 게시를 요청한 경우에만 추가로 쓰기 권한을 확인한다.
