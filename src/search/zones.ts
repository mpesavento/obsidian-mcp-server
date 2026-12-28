/**
 * Optional named search zones. Nothing about any one vault's layout is built
 * in: a deployment may name folders in SEARCH_ZONES, e.g.
 *   SEARCH_ZONES=daily=journal/daily,projects=work/projects
 * and vault_search then accepts zone: "daily". Without it, only the generic
 * `folder` filter exists.
 */

export type Zones = Record<string, string>;

/** Normalize a vault-relative folder: forward slashes, no leading/trailing slash, no "." parts. */
export function normalizeFolder(folder: string): string {
  return folder
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p && p !== ".")
    .join("/");
}

/** Parse "name=folder,name=folder". Throws on a malformed entry so a typo fails at startup. */
export function parseZones(spec: string): Zones {
  const zones: Zones = {};
  for (const raw of spec.split(",")) {
    const entry = raw.trim();
    if (!entry) continue;
    const eq = entry.indexOf("=");
    const name = eq === -1 ? "" : entry.slice(0, eq).trim();
    const folder = eq === -1 ? "" : normalizeFolder(entry.slice(eq + 1).trim());
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name) || !folder || folder.split("/").includes("..")) {
      throw new Error(`SEARCH_ZONES: invalid entry "${entry}" (expected name=folder)`);
    }
    zones[name] = folder;
  }
  return zones;
}

/** Strip the qmd://<collection>/ prefix QMD puts on result paths. */
export function stripQmdPrefix(file: string): string {
  return file.replace(/^qmd:\/\/[^/]+\//, "");
}

/** True if the vault-relative path lies in `folder` (case-insensitive; "" matches all). */
export function inFolder(vaultPath: string, folder: string): boolean {
  if (!folder) return true;
  const p = stripQmdPrefix(vaultPath).toLowerCase();
  const f = folder.toLowerCase();
  return p === f || p.startsWith(f + "/");
}
