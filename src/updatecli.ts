import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  compareSemver,
  defaultCliStateManager,
  isVersionOfferable,
  parseSemver,
  sanitizeStateReason,
  type BridgeStateFile,
  type CliStateManager,
} from "./clistate.js";

export type ManualUpdateOutcome =
  | "updated"
  | "current"
  | "check_failed"
  | "unknown_version"
  | "updating"
  | "broken"
  | "nothing_newer"
  | "rolled_back"
  | "busy";

export interface ManualUpdateResult {
  ok: boolean;
  outcome: ManualUpdateOutcome;
  from: string;
  version: string;
  latest: string | null;
  reason: string;
}

function manualResult(
  ok: boolean,
  outcome: ManualUpdateOutcome,
  from: string,
  version: string,
  latest: string | null,
  reason: string
): ManualUpdateResult {
  return { ok, outcome, from, version, latest: latest ?? null, reason: reason.trim() };
}

/**
 * Manual Cline CLI update. Unlike the automatic background update, this always
 * runs regardless of `CLINE_BRIDGE_AUTO_UPDATE`: it checks for a newer version
 * (ignoring the daily limit) and installs it when one is offerable.
 */
export async function runManualUpdate(
  manager: CliStateManager = defaultCliStateManager
): Promise<ManualUpdateResult> {
  const { state: before } = await manager.syncCatalogIfChanged();
  const from = before.cli.version;

  let state: BridgeStateFile;
  try {
    state = await manager.checkForUpdates({ forceCheck: true });
  } catch (err: any) {
    return manualResult(
      false,
      "check_failed",
      from,
      from,
      before.cli.latest_known_version ?? null,
      sanitizeStateReason(err?.message ?? String(err)) ?? "update check failed"
    );
  }

  const installed = state.cli.version;
  const latest = state.cli.latest_known_version ?? null;

  if (!installed || installed === "unknown" || !parseSemver(installed)) {
    return manualResult(
      false,
      "unknown_version",
      from,
      installed,
      latest,
      `Cannot update: installed Cline version is unknown.`
    );
  }
  if (state.cli.update_state === "updating") {
    return manualResult(
      false,
      "updating",
      from,
      installed,
      latest,
      "A Cline update is already in progress; try again when it finishes."
    );
  }
  if (state.cli.update_state === "broken") {
    return manualResult(
      false,
      "broken",
      from,
      installed,
      latest,
      "The CLI update state is broken; a previous install or rollback failed."
    );
  }
  if (!isVersionOfferable(latest, installed, state.cli.failed_versions)) {
    const newer = latest !== null && compareSemver(latest, installed) > 0;
    if (newer) {
      return manualResult(
        false,
        "nothing_newer",
        from,
        installed,
        latest,
        `Version ${latest} is newer than ${installed} but is not offered after a previous failure.`
      );
    }
    return manualResult(
      true,
      "current",
      from,
      installed,
      latest,
      `Cline is already up to date (${installed}).`
    );
  }

  const after = await manager.runSafeUpdate();
  if (after.cli.update_state === "broken") {
    return manualResult(
      false,
      "broken",
      from,
      after.cli.version,
      after.cli.latest_known_version ?? null,
      "The update failed and could not be rolled back; state is broken."
    );
  }
  if (after.cli.update_state === "rolled_back") {
    return manualResult(
      false,
      "rolled_back",
      from,
      after.cli.version,
      after.cli.latest_known_version ?? null,
      `The update to ${latest ?? "unknown"} failed and was rolled back to ${after.cli.version}.`
    );
  }
  if (!parseSemver(after.cli.version)) {
    return manualResult(
      false,
      "unknown_version",
      from,
      after.cli.version,
      after.cli.latest_known_version ?? null,
      "The installed Cline version became unknown during the update."
    );
  }
  // Compare with the version right before the install: another process may have changed it since `from`.
  if (after.cli.update_state === "ok" && compareSemver(after.cli.version, installed) > 0) {
    return manualResult(
      true,
      "updated",
      from,
      after.cli.version,
      after.cli.latest_known_version ?? null,
      `Updated Cline from ${from} to ${after.cli.version}.`
    );
  }
  if (after.cli.update_state === "updating") {
    return manualResult(
      false,
      "updating",
      from,
      after.cli.version,
      after.cli.latest_known_version ?? null,
      "The update is still in progress."
    );
  }
  return manualResult(
    false,
    "busy",
    from,
    after.cli.version,
    after.cli.latest_known_version ?? null,
    "A Cline run is active or the settings lock is held; try again later."
  );
}

export async function runUpdateCli(
  manager: CliStateManager = defaultCliStateManager,
  writeLine: (line: string) => void = (line) => { process.stdout.write(line + "\n"); }
): Promise<ManualUpdateResult> {
  const result = await runManualUpdate(manager);
  writeLine(JSON.stringify(result));
  process.exitCode = result.ok ? 0 : 1;
  return result;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  void runUpdateCli();
}
