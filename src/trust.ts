import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** The list Cline keeps of folders where it may run without asking. Same lookup order as the Cline CLI. */
export function trustedFoldersPath(env: NodeJS.ProcessEnv = process.env): string {
  const dataDir = env.CLINE_DATA_DIR?.trim()
    || path.join(env.CLINE_DIR?.trim() || path.join(os.homedir(), ".cline"), "data");
  return path.join(dataDir, "settings", "trusted-workspaces.json");
}

/** Cline trusts exact folders only (a trusted parent does not count). An unreadable list trusts nothing. */
export async function isTrustedFolder(folder: string, env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform): Promise<boolean> {
  const key = (value: string) => {
    const full = path.resolve(value);
    return platform === "win32" ? full.toLowerCase() : full;
  };
  try {
    const list = JSON.parse(await readFile(trustedFoldersPath(env), "utf8"))?.trustedWorkspaces;
    return Array.isArray(list) && list.some(item => typeof item === "string" && key(item) === key(folder));
  } catch {
    return false;
  }
}
