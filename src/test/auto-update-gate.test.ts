import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  autoUpdateEnabled,
  CliStateManager,
  formatCliReplyStatus,
  mutateStateFile,
  readStateFile,
  type CliStateDeps
} from "../clistate.js";
import { withProviderOverride } from "../settings.js";
import { runManualUpdate, runUpdateCli } from "../updatecli.js";

// CLINE_BRIDGE_AUTO_UPDATE: automatic `npm install -g cline@...` is opt-in; the manual update always works.
// Every installer here is injected; no test runs npm.

const root = await mkdtemp(path.join(os.tmpdir(), "cline-auto-update-test-"));
after(async () => { await rm(root, { recursive: true, force: true }).catch(() => {}); });
beforeEach(() => { delete process.env.CLINE_BRIDGE_AUTO_UPDATE; });

const NOW = Date.parse("2026-12-02T11:00:00.000Z");

async function setup(overrides: Partial<CliStateDeps> = {}, installedVersion: string | null = "3.0.74") {
  const dir = await mkdtemp(path.join(root, "case-"));
  const cliDir = path.join(dir, "fake-cli");
  const llmsDir = path.join(cliDir, "node_modules", "@cline", "llms");
  await mkdir(path.join(cliDir, "bin"), { recursive: true });
  await mkdir(llmsDir, { recursive: true });
  const cliPkg = path.join(cliDir, "package.json");
  if (installedVersion) await writeFile(cliPkg, JSON.stringify({ version: installedVersion }));
  await writeFile(path.join(llmsDir, "package.json"), JSON.stringify({ version: "0.2.0" }));
  const entryPath = path.join(cliDir, "bin", "cline");
  await writeFile(entryPath, "// fake cline entry");
  const settingsPath = path.join(dir, "providers.json");
  await writeFile(settingsPath, JSON.stringify({ lastUsedProvider: "cline", providers: {} }));
  const statePath = path.join(dir, "state.json");
  const installed: string[] = [];
  const counts = { views: 0 };
  const deps: CliStateDeps = {
    statePath,
    catalogPath: path.join(dir, "catalog.json"),
    statusPath: path.join(dir, "status.json"),
    providerSettingsPath: settingsPath,
    entryPath,
    wallNow: () => NOW,
    importModule: async () => ({
      GENERATED_CLINE_RECOMMENDED_MODELS: { free: [{ id: "cline-free/first-model", name: "First" }] },
      getGeneratedModelsForProvider: () => ({ "cline-free/first-model": { name: "First", contextWindow: 128000, capabilities: ["tools"] } })
    }),
    checkLatestVersion: async () => { counts.views++; return "3.0.75"; },
    installCli: async (version) => { installed.push(version); await writeFile(cliPkg, JSON.stringify({ version })); },
    pingModel: async (input) => ({
      state: "available", provider: input.provider!, model: input.model!,
      checked_at: new Date(NOW).toISOString(), expires_at: new Date(NOW + 60_000).toISOString(),
      reason: "replied PONG", source: "ping", cached: false
    }),
    ...overrides
  };
  return { manager: new CliStateManager(deps), deps, installed, counts, statePath, settingsPath, cliPkg };
}

test("autoUpdateEnabled is true only for 1 and true (trimmed, any case)", () => {
  for (const value of [undefined, "", "0", "false", "no", "yes", "on", "2"]) {
    if (value === undefined) delete process.env.CLINE_BRIDGE_AUTO_UPDATE;
    else process.env.CLINE_BRIDGE_AUTO_UPDATE = value;
    assert.equal(autoUpdateEnabled(), false, `value ${JSON.stringify(value)}`);
  }
  for (const value of ["1", "true", "TRUE", " True "]) {
    process.env.CLINE_BRIDGE_AUTO_UPDATE = value;
    assert.equal(autoUpdateEnabled(), true, `value ${JSON.stringify(value)}`);
  }
});

for (const value of [undefined, "0", "false"]) {
  test(`gate off (${value ?? "unset"}): the daily check runs and nothing installs on any automatic path`, async () => {
    if (value !== undefined) process.env.CLINE_BRIDGE_AUTO_UPDATE = value;
    const { manager, installed, counts, statePath } = await setup();

    // Path 1: straight after the daily check.
    await manager.onToolCall();
    await manager.waitForBackgroundWork();
    assert.equal(counts.views, 1, "the daily check still runs");
    const state = await readStateFile(statePath);
    assert.equal(state.cli.update_state, "update_available");
    assert.equal(state.cli.latest_known_version, "3.0.75");
    assert.equal(state.cli.last_error, null, "a skipped update is not an error");

    // Path 2: the state is already update_available.
    await manager.onToolCall();
    await manager.waitForBackgroundWork();

    // Path 3: deferred until the last active call ends.
    const end = manager.beginCall();
    await manager.onToolCall();
    end();
    await manager.waitForBackgroundWork();
    assert.deepEqual(installed, []);
    assert.equal((await readStateFile(statePath)).cli.version, "3.0.74");
  });
}

test("gate off: a deferral recorded while the gate was on does not install after it is turned off", async () => {
  process.env.CLINE_BRIDGE_AUTO_UPDATE = "1";
  const { manager, installed } = await setup();
  const end = manager.beginCall();
  await manager.onToolCall();
  await manager.waitForBackgroundWork();
  delete process.env.CLINE_BRIDGE_AUTO_UPDATE;
  end();
  await manager.waitForBackgroundWork();
  assert.deepEqual(installed, []);
});

for (const value of ["1", "TRUE"]) {
  test(`gate on (${value}): the update installs through the injected installer`, async () => {
    process.env.CLINE_BRIDGE_AUTO_UPDATE = value;
    const { manager, installed, statePath } = await setup();
    await manager.onToolCall();
    await manager.waitForBackgroundWork();
    assert.deepEqual(installed, ["3.0.75"]);
    assert.equal((await readStateFile(statePath)).cli.version, "3.0.75");
  });
}

test("the reply status says auto_update off only while an update waits and the gate is off", async () => {
  const { manager, statePath, deps } = await setup();
  const before = await readStateFile(statePath, deps);
  assert.equal("auto_update" in formatCliReplyStatus(before), false);
  await manager.onToolCall();
  await manager.waitForBackgroundWork();
  const waiting = await readStateFile(statePath);
  assert.equal(formatCliReplyStatus(waiting).auto_update, "off");
  process.env.CLINE_BRIDGE_AUTO_UPDATE = "1";
  assert.equal("auto_update" in formatCliReplyStatus(waiting), false);
});

test("gate off: an explicit runSafeUpdate still installs", async () => {
  const { manager, installed } = await setup();
  await manager.checkForUpdates();
  await manager.runSafeUpdate();
  assert.deepEqual(installed, ["3.0.75"]);
});

test("forceCheck ignores the 24 h limit; a failed forced check throws and does not stamp last_check_at", async () => {
  const { manager, counts, statePath } = await setup();
  await manager.checkForUpdates();
  await manager.checkForUpdates();
  assert.equal(counts.views, 1);
  await manager.checkForUpdates({ forceCheck: true });
  assert.equal(counts.views, 2);

  const fresh = await setup();
  await assert.rejects(
    fresh.manager.checkForUpdates({ forceCheck: true, checkLatestVersion: async () => { throw new Error("registry down"); } }),
    /registry down/
  );
  assert.equal((await readStateFile(fresh.statePath)).cli.last_check_at, null);
  assert.equal((await readStateFile(statePath)).cli.last_check_at, new Date(NOW).toISOString());
});

test("manual update: updated, then current", async () => {
  const { manager, installed } = await setup();
  const first = await runManualUpdate(manager);
  assert.equal(first.ok, true);
  assert.equal(first.outcome, "updated");
  assert.equal(first.from, "3.0.74");
  assert.equal(first.version, "3.0.75");
  const second = await runManualUpdate(manager);
  assert.equal(second.ok, true);
  assert.equal(second.outcome, "current");
  assert.deepEqual(installed, ["3.0.75"]);
});

test("manual update: a failed check installs nothing, even with an older update_available", async () => {
  const { deps, manager, installed } = await setup();
  await manager.checkForUpdates();
  const failing = new CliStateManager({ ...deps, checkLatestVersion: async () => { throw new Error("registry down"); } });
  const result = await runManualUpdate(failing);
  assert.equal(result.ok, false);
  assert.equal(result.outcome, "check_failed");
  assert.match(result.reason, /registry down/);
  assert.deepEqual(installed, []);
});

test("manual update: an unknown installed version is reported, not called current", async () => {
  const { manager, installed } = await setup({}, null);
  const result = await runManualUpdate(manager);
  assert.equal(result.ok, false);
  assert.equal(result.outcome, "unknown_version");
  assert.deepEqual(installed, []);
});

test("manual update: another process updating, and a broken state, are reported", async () => {
  const updating = await setup();
  await mutateStateFile(updating.statePath, (curr) => {
    curr.cli.update_state = "updating";
    curr.cli.updating_pid = process.pid;
    curr.cli.updating_started_at = new Date(NOW).toISOString();
    return curr;
  }, updating.deps);
  const one = await runManualUpdate(updating.manager);
  assert.deepEqual([one.ok, one.outcome], [false, "updating"]);

  const broken = await setup();
  await mutateStateFile(broken.statePath, (curr) => { curr.cli.update_state = "broken"; return curr; }, broken.deps);
  const two = await runManualUpdate(broken.manager);
  assert.deepEqual([two.ok, two.outcome], [false, "broken"]);
  assert.deepEqual([...updating.installed, ...broken.installed], []);
});

test("manual update: a failed install is rolled_back; with nothing newer the next run is nothing_newer", async () => {
  const { manager, deps, cliPkg } = await setup();
  const failing = new CliStateManager({
    ...deps,
    installCli: async (version) => {
      if (version === "3.0.75") throw new Error("install exploded");
      await writeFile(cliPkg, JSON.stringify({ version }));
    }
  });
  const first = await runManualUpdate(failing);
  assert.deepEqual([first.ok, first.outcome], [false, "rolled_back"]);
  const second = await runManualUpdate(manager);
  assert.deepEqual([second.ok, second.outcome], [false, "nothing_newer"]);
});

test("manual update: busy while a Cline run is in the settings journal", async () => {
  const { manager, installed, settingsPath } = await setup();
  let entered!: () => void;
  let finish!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const run = withProviderOverride({ provider: "cline", model: "cline-free/first-model" }, settingsPath, undefined, async () => {
    entered();
    await gate;
    return {};
  });
  await started;
  try {
    const result = await runManualUpdate(manager);
    assert.deepEqual([result.ok, result.outcome], [false, "busy"]);
    assert.deepEqual(installed, []);
  } finally {
    finish();
    await run;
  }
});

// The state after runSafeUpdate can differ from the recorded start: another bridge may change it meanwhile.
for (const [name, cli, ok, outcome] of [
  ["a newer version in state ok is updated", { version: "3.0.75", update_state: "ok" }, true, "updated"],
  ["broken wins over a changed version", { version: "3.0.75", update_state: "broken" }, false, "broken"],
  ["rolled_back wins over a changed version", { version: "3.0.73", update_state: "rolled_back" }, false, "rolled_back"],
  ["updating wins over a changed version", { version: "3.0.75", update_state: "updating" }, false, "updating"],
  ["a changed version that still waits for an update is busy", { version: "3.0.75", update_state: "update_available" }, false, "busy"],
  ["an older version in state ok is not updated", { version: "3.0.73", update_state: "ok" }, false, "busy"],
  ["a version that became unknown is not updated", { version: "unknown", update_state: "ok" }, false, "unknown_version"]
] as const) {
  test(`manual update, after runSafeUpdate: ${name}`, async () => {
    const { manager, statePath, deps } = await setup();
    manager.runSafeUpdate = async () => {
      const state = await readStateFile(statePath, deps);
      return { ...state, cli: { ...state.cli, ...cli } };
    };
    const result = await runManualUpdate(manager);
    assert.deepEqual([result.ok, result.outcome], [ok, outcome]);
  });
}

test("manual update: another process that updated during the check is not reported as this update", async () => {
  const { manager, statePath, deps, installed } = await setup();
  manager.checkForUpdates = async () => mutateStateFile(statePath, (curr) => {
    curr.cli.version = "3.0.75";
    curr.cli.latest_known_version = "3.0.76";
    curr.cli.update_state = "update_available";
    return curr;
  }, deps);
  // Nothing installed here; state ok makes the version comparison decide.
  manager.runSafeUpdate = async () => {
    const state = await readStateFile(statePath, deps);
    return { ...state, cli: { ...state.cli, update_state: "ok" } };
  };
  const result = await runManualUpdate(manager);
  assert.deepEqual([result.ok, result.outcome], [false, "busy"]);
  assert.deepEqual(installed, []);
});

test("manual update: a failed install whose rollback also fails is broken", async () => {
  const { manager } = await setup({ installCli: async () => { throw new Error("npm is down"); } });
  const result = await runManualUpdate(manager);
  assert.deepEqual([result.ok, result.outcome], [false, "broken"]);
});

test("runUpdateCli prints one JSON line and exits 0 only for updated and current", async () => {
  const before = process.exitCode;
  try {
    const lines: string[] = [];
    const good = await setup();
    await runUpdateCli(good.manager, (line) => lines.push(line));
    assert.equal(process.exitCode, 0);
    const bad = await setup({ checkLatestVersion: async () => { throw new Error("registry down"); } });
    await runUpdateCli(bad.manager, (line) => lines.push(line));
    assert.equal(process.exitCode, 1);
    assert.deepEqual(lines.map((line) => JSON.parse(line).outcome), ["updated", "check_failed"]);
  } finally {
    process.exitCode = before;
  }
});
