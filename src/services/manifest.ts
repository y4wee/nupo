import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/** Recursively finds all __manifest__.py files under a directory. */
async function findManifests(dir: string): Promise<string[]> {
  const results: string[] = [];
  let entries: string[] = [];
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    entries = (await (readdir as any)(dir, { recursive: true })) as string[];
  } catch {
    return results;
  }
  for (const entry of entries) {
    if (entry.endsWith('__manifest__.py')) {
      results.push(join(dir, entry));
    }
  }
  return results;
}

/** Extracts the python list from external_dependencies in a manifest file content. */
function extractPythonDeps(content: string): string[] {
  // Match the external_dependencies block (handles both single and double quotes)
  const depsBlock = content.match(/['"]external_dependencies['"]\s*:\s*\{([^}]*)\}/s);
  if (!depsBlock) return [];
  const pyList = depsBlock[1].match(/['"]python['"]\s*:\s*\[([^\]]*)\]/s);
  if (!pyList) return [];
  return [...pyList[1].matchAll(/['"]([^'"]+)['"]/g)].map(m => m[1]!);
}

export interface ManifestScanResult {
  deps: string[];           // unique python deps found
  manifestCount: number;    // number of manifests scanned
}

/**
 * Scans all __manifest__.py files under customPath and returns
 * the unique set of python external_dependencies found.
 */
export async function scanManifestDependencies(customPath: string): Promise<ManifestScanResult> {
  const manifests = await findManifests(customPath);
  const seen = new Set<string>();

  for (const path of manifests) {
    try {
      const content = await readFile(path, 'utf-8');
      for (const dep of extractPythonDeps(content)) {
        seen.add(dep);
      }
    } catch { /* skip unreadable files */ }
  }

  return { deps: [...seen].sort(), manifestCount: manifests.length };
}

/** Extracts the 'version' value from a manifest file content (Odoo defaults to '1.0'). */
function extractVersion(content: string): string {
  const m = content.match(/['"]version['"]\s*:\s*['"]([^'"]+)['"]/);
  return m ? m[1]!.trim() : '1.0';
}

/**
 * Scans __manifest__.py files under each path, in order, and returns
 * module name -> manifest version. The first occurrence of a module wins,
 * matching Odoo's addons-path resolution.
 */
export async function scanManifestVersions(paths: string[]): Promise<Record<string, string>> {
  const versions: Record<string, string> = {};
  for (const dir of paths) {
    for (const path of await findManifests(dir)) {
      const name = basename(dirname(path));
      if (name in versions) continue;
      try {
        versions[name] = extractVersion(await readFile(path, 'utf-8'));
      } catch { /* skip unreadable files */ }
    }
  }
  return versions;
}

/** Mirrors Odoo's adapt_version(): prefixes the series unless already present. */
export function normalizeModuleVersion(version: string, series: string): string {
  if (version === series || !version.startsWith(`${series}.`)) return `${series}.${version}`;
  return version;
}

/**
 * Returns installed modules whose manifest version differs from the
 * version stored in the database (upgrade or downgrade), sorted by name.
 */
export function computeModulesToUpdate(
  manifestVersions: Record<string, string>,
  installedVersions: Record<string, string>,
  series: string,
): string[] {
  return Object.keys(installedVersions)
    .filter(name => name in manifestVersions)
    .filter(name => normalizeModuleVersion(manifestVersions[name]!, series) !== installedVersions[name])
    .sort();
}
