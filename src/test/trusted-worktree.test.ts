import assert from "node:assert/strict";
import "./git-test-serial.js";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ClineRunError, runCline, type ClineInvocationOptions } from "../runner.js";
import { isTrustedFolder, trustedFoldersPath } from "../trust.js";
import { askClineWorkspace } from "../workspace.js";

// Cline refuses a folder that is not on its trusted list. A temporary worktree has a random name, so the bridge
// trusts it for that one launch, and only when its source repository is itself on the list.

async function fixture(t: test.TestContext) {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "cline-trust-")));
  const root = path.join(base, "repo"), data = path.join(base, "data");
  await mkdir(root); await mkdir(path.join(data, "settings"), { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "--quiet");
  await writeFile(path.join(root, "a.txt"), "a");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=t@example.invalid", "commit", "-qm", "baseline");
  const saved = { data: process.env.CLINE_DATA_DIR, trust: process.env.CLINE_TRUST_WORKSPACE };
  process.env.CLINE_DATA_DIR = data;
  delete process.env.CLINE_TRUST_WORKSPACE;
  t.after(async () => {
    for (const [name, value] of [["CLINE_DATA_DIR", saved.data], ["CLINE_TRUST_WORKSPACE", saved.trust]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(base, { recursive: true, force: true, maxRetries: 5 });
  });
  const list = (content: string) => writeFile(path.join(data, "settings", "trusted-workspaces.json"), content);
  return { base, root, list, trust: (...folders: string[]) => list(JSON.stringify({ trustedWorkspaces: folders })) };
}

function fake(base: string, envs: NodeJS.ProcessEnv[], refuse = false): Partial<ClineInvocationOptions> {
  return {
    promptPreamble: "", maxAttempts: 1, recordStatus: false, respectQuotaLock: false,
    deps: {
      providerSettingsPath: path.join(base, "providers.json"), entryPath: "mock/cline", access: async () => {},
      spawn: ((_file: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
        envs.push(options.env);
        const child = new EventEmitter() as any;
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
        child.stdout.destroy = () => {}; child.stderr.destroy = () => {}; child.kill = () => {};
        queueMicrotask(() => {
          if (refuse) child.stderr.emit("data", Buffer.from(JSON.stringify({ type: "error", message: "C:/x is not a trusted folder." }) + "\n"));
          else child.stdout.emit("data", Buffer.from(JSON.stringify({ type: "run_result", finishReason: "completed", text: "done" }) + "\n"));
          child.emit("close", refuse ? 1 : 0);
        });
        return child;
      }) as any
    }
  };
}

const ask = (cwd: string, options: Partial<ClineInvocationOptions>) =>
  askClineWorkspace({ cwd, prompt: "Inspect", codeMap: false, provider: "cline", model: "m" }, undefined, options);

test("a worktree of a trusted repository is trusted for that launch only", async t => {
  const f = await fixture(t);
  await f.trust(f.root);
  const envs: NodeJS.ProcessEnv[] = [];
  await ask(f.root, fake(f.base, envs));
  assert.deepEqual(envs.map(e => e.CLINE_TRUST_WORKSPACE), ["1"]);
  assert.equal(process.env.CLINE_TRUST_WORKSPACE, undefined, "the bridge's own environment must not change");
});

test("a source that is not listed gets no trust, and the refusal names the source", async t => {
  const f = await fixture(t);
  await f.trust(f.base, path.join(f.root, "sub"));
  const envs: NodeJS.ProcessEnv[] = [];
  await assert.rejects(ask(f.root, fake(f.base, envs, true)), (error: unknown) => {
    assert.ok(error instanceof ClineRunError);
    assert.ok(error.notes?.some(n => n.includes(path.resolve(f.root)) && n.includes("trusted")), JSON.stringify(error.notes));
    return true;
  });
  assert.deepEqual(envs.map(e => e.CLINE_TRUST_WORKSPACE), [undefined]);
});

test("a missing or damaged list trusts nothing", async t => {
  const f = await fixture(t);
  assert.equal(await isTrustedFolder(f.root), false);
  for (const content of ["{oops", "null", "[]", JSON.stringify({ trustedWorkspaces: "x" }), JSON.stringify({ trustedWorkspaces: [1, null] })]) {
    await f.list(content);
    assert.equal(await isTrustedFolder(f.root), false, content);
  }
});

test("letter case matters except on Windows", async t => {
  const f = await fixture(t);
  await f.trust(f.root.toUpperCase());
  assert.equal(await isTrustedFolder(f.root, process.env, "win32"), true);
  assert.equal(await isTrustedFolder(f.root, process.env, "linux"), false);
});

test("a run outside a temporary worktree never gets the variable", async t => {
  const f = await fixture(t);
  await f.trust(f.root);
  const envs: NodeJS.ProcessEnv[] = [];
  await runCline({ prompt: "Hi", cwd: f.root, provider: "cline", model: "m" }, undefined, fake(f.base, envs));
  assert.deepEqual(envs.map(e => e.CLINE_TRUST_WORKSPACE), [undefined]);
});

test("the list is looked up like the Cline CLI does", () => {
  const tail = ["settings", "trusted-workspaces.json"];
  assert.equal(trustedFoldersPath({ CLINE_DATA_DIR: "d", CLINE_DIR: "c" }), path.join("d", ...tail));
  assert.equal(trustedFoldersPath({ CLINE_DIR: "c" }), path.join("c", "data", ...tail));
  assert.equal(trustedFoldersPath({}), path.join(os.homedir(), ".cline", "data", ...tail));
});
