import assert from "node:assert/strict";
import test from "node:test";
import { WORKING_RULES } from "../rules.js";
import { buildWorkspaceSystemPrompt, WORKSPACE_SYSTEM_PROMPT } from "../workspace.js";
import { buildEditSystemPrompt, EDIT_SYSTEM_PROMPT } from "../edits.js";
import { MAX_SYSTEM_PROMPT_CHARACTERS, NO_TOOLS_PREAMBLE } from "../runner.js";

test("workspace and edits retain shared working rules within the system prompt limit", () => {
  for (const prompt of [WORKSPACE_SYSTEM_PROMPT, EDIT_SYSTEM_PROMPT]) {
    assert.ok(prompt.endsWith(WORKING_RULES));
    assert.ok(prompt.length <= MAX_SYSTEM_PROMPT_CHARACTERS);
  }
  assert.match(WORKSPACE_SYSTEM_PROMPT, /analysis-only/);
  assert.match(EDIT_SYSTEM_PROMPT, /summarize the changed files in your final response/);
  // The bridge runs the caller's check; Cline must not burn steps running the suite itself.
  assert.match(EDIT_SYSTEM_PROMPT, /Do not run the test suite or the build yourself/);
  assert.doesNotMatch(EDIT_SYSTEM_PROMPT, /run safe, relevant verification commands/);
  assert.ok(!NO_TOOLS_PREAMBLE.includes(WORKING_RULES));
});

test("working rules match the measured rule text exactly, separated by newlines", () => {
  assert.equal(WORKING_RULES, [
    "Working rules (each tool step resends the whole conversation, so fewer, larger steps cost less):",
    "1. Batch: put all independent reads and searches into one step.",
    "2. To find or list a pattern across files, use one search_codebase call with all the regexes you need instead of reading files.",
    "3. If a Code map is given, its names and line numbers are exact for HEAD: use them directly and do not re-verify them.",
    "4. When you must read, read a file under about 600 lines whole in one call; for a longer file read only the ranges you need, each at least 200 lines. Never page through a file in small slices and never re-read lines you already have.",
    "5. Never repeat a failing call. After 2 failures on the same file or command, change approach or stop and report what failed.",
    "6. Stop as soon as the requested output is complete and follow the requested output format exactly.",
    "7. If you end with submit_and_exit, first write the complete requested output as normal message text in that same step. Its summary is not the answer."
  ].join("\n"));
});

test("both prompt builders prepend the run cwd and OS before mode instructions and rules", () => {
  const cwd = "C:\\Test Repo\\current-run";
  for (const [build, modeText, location] of [
    [buildWorkspaceSystemPrompt, WORKSPACE_SYSTEM_PROMPT, "a disposable Git worktree of the repository"],
    [buildEditSystemPrompt, EDIT_SYSTEM_PROMPT, "the repository checkout"]
  ] as const) {
    const environment = `Environment: the working directory is ${cwd} (${location}). Use paths relative to it, or absolute paths under it. `;
    const windows = build(cwd, "win32");
    assert.equal(windows, environment + "The OS is Windows. Shell commands run in Windows PowerShell 5.1 with the working directory already set: do not cd, separate commands with ';' (never '&&' or '||'), and do not use Unix tools (find, grep, sed, head, tail, cat); use Select-String, Get-ChildItem, Get-Content and Select-Object -First N instead.\n" + modeText);
    assert.equal(build(cwd, "linux"), environment + "The OS is Linux. Shell commands run in bash with the working directory already set: do not cd.\n" + modeText);
    assert.equal(build(cwd, "darwin"), environment + "The OS is darwin. Shell commands run in bash with the working directory already set: do not cd.\n" + modeText);
    assert.ok(windows.length <= MAX_SYSTEM_PROMPT_CHARACTERS);
    assert.ok(windows.endsWith(WORKING_RULES));
  }
});
