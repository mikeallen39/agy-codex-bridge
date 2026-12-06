import fs from "node:fs";
import path from "node:path";

export interface GuardOptions {
  allowedRoots?: string[];
}

/**
 * Parse CODEX_BRIDGE_ALLOWED_ROOTS env variable (comma or path.delimiter separated).
 */
export function parseAllowedRootsFromEnv(envValue?: string): string[] {
  if (!envValue || !envValue.trim()) {
    return [];
  }
  const raw = envValue
    .split(/[,:;]/)
    .map((item) => item.trim())
    .filter(Boolean);

  // On Windows, drive letters like C:\ would split on ':', so prefer comma or path.delimiter when present.
  if (process.platform === "win32") {
    return envValue
      .split(/[;,]/)
      .map((item) => item.trim())
      .filter(Boolean)
      .map((p) => path.resolve(p));
  }

  return raw.map((p) => path.resolve(p));
}

/**
 * Resolve and validate a target working directory against optional allowed roots.
 * Resolves symlinks via realpathSync to prevent symlink escape attacks.
 */
export function validateWorkingDirectory(
  targetCwd: string,
  options: GuardOptions = {}
): string {
  if (!targetCwd || !targetCwd.trim()) {
    throw new Error("Working directory (cwd) is required.");
  }

  const expanded = targetCwd.startsWith("~")
    ? path.join(process.env.HOME || process.env.USERPROFILE || "", targetCwd.slice(1))
    : targetCwd;

  const resolved = path.resolve(expanded);

  if (!fs.existsSync(resolved)) {
    throw new Error(`Working directory does not exist: ${resolved}`);
  }

  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Working directory is not a directory: ${resolved}`);
  }

  const realTarget = fs.realpathSync(resolved);
  const allowedRoots = options.allowedRoots ?? [];

  if (allowedRoots.length > 0) {
    const isAllowed = allowedRoots.some((root) => {
      if (!fs.existsSync(root)) return false;
      const realRoot = fs.realpathSync(path.resolve(root));
      const rel = path.relative(realRoot, realTarget);
      return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
    });

    if (!isAllowed) {
      throw new Error(
        `Access denied: "${realTarget}" is outside CODEX_BRIDGE_ALLOWED_ROOTS.`
      );
    }
  }

  return realTarget;
}
