# One source for human and AI testing

[Optional local verification](../tc-ai/VERIFY.md) covers engine detection, integer and state models, C++ assertions, TLC and live reproduction handoff.

Use the same case ID and steps from authoring through verification. The public runner works with local files. It has no built-in game, account, server or device controls.

## First run in your environment

“A게임 tc-ai 진행해줘”라고 요청하면 AI가 현재 프로젝트부터 확인합니다. 처음 한 번 연결한 다음에는 같은 요청으로 시작할 수 있습니다. 게임 이름만 아는 상태에서는 실제 테스트를 완료할 수 없습니다.

- **Claude Code**에서 스킬을 설치했다면 `/tc-ai A게임 진행해줘`로 시작합니다. [설치 안내](SETUP.md)
- **Codex**에서는 저장소를 열고 “skills/tc-ai/SKILL.md를 읽고 A게임 tc-ai 진행해줘”라고 요청합니다. 기획서부터 시작할 때는 [Codex 설정](../skills/tc-team/codex.md)을 따릅니다. 기존 TC 파일이 있으면 생성 설정을 건너뜁니다.

### 처음 연결할 때

1. **프로젝트와 자료**를 확인합니다. 열려 있는 게임 폴더에서 사람용 TC 파일이나 지정한 시트 탭을 찾습니다. 기획서만 있으면 tc-team으로 먼저 만듭니다. 여러 게임이나 탭이 섞여 있을 때는 어느 것을 사용할지만 묻습니다. 자료가 전혀 없으면 TC나 기획서 중 하나를 요청합니다.
2. **실행 환경**을 확인합니다. OS, 셸, Node 버전과 프로젝트가 제공하는 테스트 방법을 살핍니다. 아래 표에서 해당하는 줄만 안내합니다. 게임의 종류나 엔진을 추측하지 않습니다.
3. **실제 실행**을 요청했고 대상과 권한이 분명하면, 최신 TC와 현재 빌드를 대조하고 가능한 ID를 한 건씩 실행합니다. 실제 관찰 자료와 기대 결과를 비교한 뒤 보고서를 만듭니다. 연결이 없으면 가능한 TC와 보류 사유를 먼저 정리합니다. 샘플 실행은 필요 없습니다.

| 환경 | AI가 확인하고 안내할 내용 |
|---|---|
| PC | 프로젝트의 테스트 전용 실행 방법, 설치된 빌드, 테스트 프로필, 조작과 로그 수집 방법, 초기화 방법을 확인합니다. 기존 자동화 도구가 있다면 아래 연결 함수에서 호출합니다. |
| Android | 사용 중인 도구에 맞춰 기기와 테스트 앱을 확인합니다. ADB를 사용한다면 `adb devices -l`에서 승인된 기기를 구분합니다. 여러 대면 대상을 먼저 정합니다. 패키지와 빌드를 대조하고 프로젝트의 UI 테스트나 게임 테스트 도구를 연결합니다. |
| iOS 또는 기존 실행 기록 | 현재 지원 범위는 결과 가져오기입니다. 실제 빌드, 원본 TC, 관찰 기록이 일치할 때만 아래 record 절차를 사용합니다. |

게임 조작 도구가 있다면 [연결 함수](#connect-a-trusted-runner)에 입력할 실행 명령, 결과와 증거의 위치, 원상 복구 방법을 프로젝트에서 확인합니다. 도구가 없으면 먼저 사용할 수 있는 테스트 인터페이스를 안내합니다. 실행 파일이나 기기가 보이는 것만으로는 TC의 스탭을 수행할 수 없습니다.

### 다음 실행에서 재사용하기

필요하면 사용자가 지정한 비공개 프로젝트 폴더의 `QA_ENV.md`에 다음 항목을 기록합니다. 게임별로 분리하고 비밀번호, 토큰, 계정 정보는 저장하지 않습니다. AI가 참조하는 메모이며 CLI가 자동 실행하는 설정 파일은 아닙니다.

- 게임 이름, 프로젝트 위치, 사람용 TC 파일 또는 시트 탭
- 플랫폼, 테스트 대상 식별 방법, 현재 빌드 확인 방법
- 검토한 연결 모듈 위치, 지원하는 TC 범위, 초기화 방법과 증거 폴더

다음 요청에서는 해당 게임의 메모를 참고해 실제 파일, 기기, 빌드와 권한을 다시 확인합니다. 연결되지 않은 부분만 물어봅니다. 결과에는 실측한 건수와 보류, 미실행 건수, 증거 위치를 구분합니다. 준비만 끝났다면 “실측 0건”과 다음에 필요한 연결을 표시합니다.

## Start with your own cases

From the repository root with Node.js 20 or newer, use a new private directory outside the checkout. Replace the file and build with yours. No model, npm dependencies, Google credentials or sample run are required for these commands.

```sh
node tc-ai/tc.cjs import ../tc-ai-run ./tcteam_tc_final.json build-42
node tc-ai/tc.cjs run ../tc-ai-run PC
node tc-ai/tc.cjs report ../tc-ai-run
```

Open `index.html` locally. Expand a row for steps, manual values, observations, links and evidence. Filter by platform, status or PC disagreement. Counts refer to targets. Each source ID has one row per target. Exports cover all rows, including holds. Mobile human results are shared context. They cannot establish platform-specific agreement.

- **From a spec** — use `/tc-team <spec>`. With no sheet, the driver prepares the source in a new feature folder and runs `bash tc-team/scripts/run_pipeline_full.sh --feature "$FEATURE_NAME" --no-sheet`. Use its successful S5 output under `team/specs/<feature>/tcteam_tc_final.json`. When publishing is requested use the standard Sheet workflow.
- **From an existing Sheet** — prefer a fresh snapshot, especially after manual edits. With Google auth configured, run this in Bash from the repository root, using your own sheet ID and tab.

```sh
node scripts/util/read_gsheet_data.js "$SHEET_ID" "$TAB" --range A:K > ../sheet.json
node tc-ai/tc.cjs import ../tc-ai-run ../sheet.json build-42
```

Use one run folder per input path and tab. Input is UTF-8 JSON with `headers` and `rows`, or `values` / `rows` with the header first. Keep string IDs including leading zeros. Columns are matched by name in any order. Required columns are TC ID, 대분류, 중분류, 소분류, 검증단계, 재현 스탭, 플랫폼, PC 결과, 모바일 결과, 비고. 링크 and 담당자 are optional. A:J works for S5. For Sheets with a link in J include K. Exclude unrelated panels and summary rows. Supported platform values include PC, 모바일, PC/모바일, Android, AOS and iOS. Do not merge different tabs. Refresh the exported file and repeat import when the source changes. The runner checks the local file before execution and recording. It cannot detect remote edits until you refresh.

## Add what you have

| Optional input | Benefit | Without it |
| --- | --- | --- |
| Rules, glossary, related documents and approved answers | Resolve conditions and numeric limits | Generate from available evidence and hold unanswered questions |
| Screens and state examples | Check visual states and exact wording | Defer those observations |
| Past issues, changes and earlier builds | Prioritize regressions | Work from current scope |
| Sheet access | Compare the latest manual values | Read a local snapshot |
| Build, test profile, reset procedure and adapter | Run approved cases on a specific target | Preview eligible IDs and report gaps |
| Logs, screenshots or video | Check observed behavior against expectations | Use REVIEW or BLOCKED |
| Tracker URL | Follow an externally registered issue | Keep a local draft |

## Connect a trusted runner

Use an absolute path to project-owned CommonJS code, kept outside the clone. The adapter runs with your account's permissions. Review it before use. The CLI never chooses code from the input. Without `--live` the command only lists eligible IDs. One live invocation runs one exact ID. For a batch, repeat for authorized IDs, with one controller per device. Stop on unsafe state. iOS supports record only.

```sh
node tc-ai/tc.cjs run ../tc-ai-run Android --live "$ADAPTER" 001
```

Export an async function. Connect the two project functions below to your own test framework. Check the observed build and device, set a timeout, isolate the test account and reset the state. Return an absolute path to a new observation. The runner validates metadata and file integrity. Your adapter and reviewer determine whether the evidence actually demonstrates the behavior.

```js
module.exports = async ({id, target, steps, test, digest, build, dir}) => {
  const device = await connectTestDevice(target)
  if (device.build !== build) throw Error('Unexpected build')
  try {
    const result = await observeCase(device, {id, steps, test, dir})
    return {id, target, digest, build, verdict: result.verdict,
      expected: result.expected, actual: result.actual, evidence: result.absolutePath}
  } finally {
    await device.reset()
  }
}
```

To import an observation from a trusted tool, save the same return object as JSON. Use the original snapshot digest printed by import and the actual build. Reject stale observations instead of relabeling them. Target is PC, Android or iOS. PASS and FAIL require expected, actual and a nonempty file (PNG, JPEG, WebP, MP4, WebM, LOG, TXT or JSON). REVIEW and BLOCKED require actual describing the gap. Run report to recheck archived evidence. Missing or altered files demote a result to REVIEW.

```sh
node tc-ai/tc.cjs record ../tc-ai-run ../result.json
node tc-ai/tc.cjs issue ../tc-ai-run Android 001 draft
node tc-ai/tc.cjs issue ../tc-ai-run Android 001 open "$ISSUE_URL"
node tc-ai/tc.cjs issue ../tc-ai-run Android 001 closed
```

Issue commands apply to the current verified FAIL. They only update local data. Supply a plain HTTPS link after registration. No external issue, upload or Sheet write is performed. The latest observation for each ID, build, source hash and platform appears in the report. Earlier observations and issue snapshots remain in `plan.json`. All local issues are exported to `issues.json`. Refresh the report after changes. Keep the whole directory private. It contains source data, absolute paths, manual results and evidence.

## Troubleshooting

- A basic case remains for human review. Pending design questions, deferred features, target mismatch and N/A stay on hold. Resolve them in the source first.
- When a source changes, import again. A byte change invalidates the previous match. If a lock survives interruption, verify that no writer or device controller is running before removing the stale plan lock.
- The old Markdown exporter remains available for existing users via `node tc-team-ai/scripts/run_ai.js`. Its rules and previous outputs are preserved. The installer skips the former skill and leaves older user installations untouched. Do not run the exporter as an extra generation step.
