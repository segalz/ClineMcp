# Post-merge cleanup (owner's prompt, 2026-12-02)

Source: the owner's `CLAUDE_CODE_CLINE_MCP_CLEANUP_PROMPT.md`, with the changes below. Branch: `chore/post-merge-cleanup`, from `main` b607244. No commit and no push before the owner approves. No Codex (owner, 2026-12-02).

## Roles

| Step | Who |
|---|---|
| Plan | Claude |
| Plan review | a free model through the Cline bridge, then Grok 4.7 (Windows install, at the owner's request; the WSL install is logged out) |
| Failing tests | Claude |
| Code | a free bridge chosen by `pick`, one checked edit with at most 2 fix runs; after 2 failed calls, Claude writes it |
| Diff review | Claude, then Grok 4.7 (Windows, read-only) |
| Full suite | Claude |
| Commit and push | only after the owner's OK |

## Changes to the owner's prompt

- **3a, visibility:** stay public. `cloud-agents-lab/.github/workflows/agent-run.yml:71` clones ClineMcp without a token.
- **3b, untracking `plan/`:** no. Once the commit reaches `ClineMcp-linux` and `cline-home`, Git deletes `plan/` from their disks. It also stays in the public history.
- **3c, license:** not now. It is the owner's decision.
- **Step 2, added:** a manual update command. None exists today: no tool or script calls `runSafeCliUpdate`.

## Work

### 1. CI on `main`
`.github/workflows/linux-port.yml`: push on `main` and `linux-support`, pull requests to `main`, `workflow_dispatch`. Nothing else in the file changes.

### 2. `CLINE_BRIDGE_AUTO_UPDATE`, off by default
- One helper, `autoUpdateEnabled()`, in `src/clistate.ts`: true only for `1` or `true` (trimmed, case-insensitive). It is read on every call.
- Automatic installs start from three places, and all three are gated:
  - `onToolCall`, after the daily check;
  - `onToolCall`, when the state is already `update_available`;
  - `startBackgroundUpdate`, which also serves `startPendingUpdate`.
- `runSafeUpdate` itself is not gated, so a manual update and its rollback keep working.
- The daily `npm view` check stays on. The state stays `update_available`, so `state.json` keeps its format for model-picker.
- The reply's `cli` object gets `auto_update: "off"` when an update is available and the gate is off. It is a status, not an error.

### 3. Manual update
- `src/updatecli.ts` (run as `node dist/updatecli.js`, like `pingall.ts`, so tests can import it), plus the npm script `update:cline`. It forces a version check, then runs `runSafeCliUpdate`, and prints one JSON line.
- `forceCheck` on `CliStateDeps`, read inside the locked mutator of `checkForUpdates`:
  - it ignores the 24 h limit;
  - `last_check_at` is written only after a successful check, so a failed manual check does not block the bridge's daily check;
  - a failed check is thrown to the script, which then installs nothing, even if an older `update_available` is still recorded.
- Never move `wallNow` forward: that clock is stored and would block the real daily check.
- The returned state alone does not separate the reasons, so the script works them out in this order:
  1. the check failed: report its error;
  2. the installed version is `unknown` (today this ends as state `ok`, so it must be tested first);
  3. `updating`: another process is updating;
  4. `broken`: the owner has to look at it;
  5. nothing offerable: already current, or `rolled_back` with nothing newer than the failed version;
  6. after `runSafeCliUpdate`: the version changed (updated); `failed_versions` grew (the install failed and was rolled back, or is broken); still `update_available` (busy: live runs or the settings lock, try again later).
- Exit code 0: updated or already current. Exit code 1: every other case.
- Known limit, already true of the automatic update: a call in another bridge that is not in the settings journal yet is invisible to the updater. The README says to run the command only when no Cline task is running. No new lock.

### 4. Tests and docs
- New `src/test/auto-update-gate.test.ts`, always with an injected installer:
  - unset, `0` and `false` never install, on any of the three paths;
  - `1` and `TRUE` install;
  - the daily check still runs when the gate is off;
  - `runSafeUpdate` works when the gate is off;
  - the forced check ignores the 24 h limit, and a failed one neither stamps `last_check_at` nor installs;
  - each no-install reason in section 3.
- Existing tests that expect an automatic install (`clistate.test.ts`, `plan-s1-update-during-call.test.ts`) set the variable to `1` at the top. No assertion changes.
- README: the variable, its default, and the manual command.

### 5. Personal paths in `plan/`
Three files (four lines) contain the owner's Windows user folder. Replace it with `~`. No email address was found. Git history is not rewritten.

## Review (2026-12-02)
First reviewer: `cline-free/nemotron-3.5-super-vl` through `ask_cline_workspace`, on committed code.
- Confirmed: `runInstallCliVersion` is reachable only through `runSafeUpdate`, so the gates cover every automatic install. `updatePending` and a stale `updating` state do not get stuck.
- Accepted: the script must report every no-install reason (section 3).
- No change needed: the existing tests need the variable set to `1` (already in section 4), and `auto_update` is missing from replies in state `ok` (intended: it appears only when an update is available).
- Found by Claude: model-picker `cli_maintenance.py:607` says the Cline bridge installs an available update by itself. That becomes false with the gate off. A one-line wording fix in model-picker, after this branch is merged.

Second reviewer: Grok 4.7, Windows install, read-only.
- Confirmed: the three gates are needed and enough. Gating `startBackgroundUpdate` alone would miss the direct call after the daily check (`clistate.ts:1360`). Only the two listed test files expect an automatic install. Git does delete `plan/` in clean checkouts that pull the removal (3b).
- Accepted: section 3 rewritten (`forceCheck`, the failed check, the order of the reasons, the known limit).
- Accepted as is: while a pull request from `linux-support` to `main` is open, one commit runs the CI matrix twice. The workflow has no secrets and a read-only token, so pull requests from forks are safe.

## Implementation and diff review (2026-12-02)
- Code: `cline-free/nemotron-3.5-super-vl` through `cline_start` (mode `edits`), one call, 0 fix runs, check passed (40/40).
- Claude: `updatecli.ts` tested "version changed" before `broken`. Order fixed.
- Grok 4.7 (Windows), `clistate.ts` gates and `forceCheck`: APPROVE, no findings.
- Grok 4.7 (Windows), `updatecli.ts`: REJECT with three points.
  - Accepted: a rollback could be reported as `updated` when the recorded version changed meanwhile. The script now decides by `update_state` (`broken`, then `rolled_back`) before comparing versions, not by the length of `failed_versions`.
  - Not reachable: a repeat failure of the same version (it is never offered again), and a null `latest` or an offerable version without `update_available` after a successful forced check.
  - Grok did not see this fix; AGY reviewed it (below).
- `nvidia/poolside/laguna-xs-2.1` (OpenCode), `updatecli.ts`: three findings, all refuted against the code.
- AGY `gemini-4-neon-high` (plan mode; the owner asked for another reviewer, Claude chose AGY), `updatecli.ts` and the test file: REJECT.
  - Accepted: `updated` was decided by "version differs from the start", so another process's change or an unknown version could be reported as success. It now needs state `ok` and a version newer than the one right before the install.
  - Accepted: ten tests added (outcomes after `runSafeUpdate`, another process, a failed rollback, JSON line and exit code). Four of them failed before the fix. One state read in the tests now uses the fake CLI.
  - Not added: a self-check rollback and a deferred install with the gate on. `clistate.test.ts` and `plan-s1-update-during-call.test.ts` already cover them.
  - Second AGY pass on the fix: the code is correct and complete (0 defects); two test cases for the version comparison were missing and are added. Removing or weakening that comparison now fails the tests.
- Grok did not review the test file: that scope timed out. Four Grok calls timed out (330-630 s). In the one session checked, it was still streaming reasoning, not hung; `agent-intern` cannot set Grok's effort.

## Check
- `npm run build`, then `npm test` on Windows. Compare any failure with the known-flaky list in `plan/linux-port/baseline.md`.
- Show `git status`, `git diff --stat` and the exact pass/fail counts, then stop for approval.

## Not in scope
- `C:\Develop\ClineMcp-linux`, the `linux-support` branch, force-pushes, history rewrites, and splitting large files.
- openCodeHelperMcp `linux-support` (30 commits not in its `main`): a separate question for the owner.
