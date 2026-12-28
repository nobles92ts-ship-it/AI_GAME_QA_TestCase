# One source for human and AI testing

Use the same case ID and steps from authoring through verification. The public runner works with local files. It has no built-in game, account, server or device controls.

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
