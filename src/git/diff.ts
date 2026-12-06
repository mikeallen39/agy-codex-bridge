import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const statusPathFields: Partial<Record<string, number>> = { "1": 8, u: 10, "?": 1 };

interface WorkingTreeSnapshot {
  root: string;
  entries: Map<string, string>;
}

async function fingerprintWorktreePath(file: string): Promise<string> {
  try {
    const stat = await lstat(file);
    if (stat.isSymbolicLink()) return `link:${await readlink(file)}`;
    if (!stat.isFile()) return "non-file";

    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest("hex");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
}

/** Capture Git-visible state without staging files or changing the working tree. */
export async function captureWorkingTree(cwd: string): Promise<WorkingTreeSnapshot | null> {
  try {
    const topLevel = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      timeout: 10_000,
    });
    const root = topLevel.stdout.replace(/\r?\n$/, "");
    const scope = path.relative(root, cwd).split(path.sep).join("/") || ".";
    const { stdout } = await execFileAsync(
      "git",
      [
        "--no-optional-locks", "--literal-pathspecs", "status", "--porcelain=v2", "-z",
        "--no-renames", "--untracked-files=all", "--", scope,
      ],
      { cwd: root, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }
    );

    const entries = new Map<string, string>();
    for (const record of stdout.split("\0")) {
      if (!record) continue;
      const fields = record.split(" ");
      // Porcelain v2 includes fixed index fields before the literal, NUL-delimited path.
      const pathField = statusPathFields[fields[0]];
      if (pathField === undefined) return null;
      const file = fields.slice(pathField).join(" ");
      const indexState = fields.slice(0, pathField).join(" ");
      const worktreeState = await fingerprintWorktreePath(path.join(root, file));
      entries.set(file, `${indexState}\0${worktreeState}`);
    }
    return { root, entries };
  } catch {
    return null;
  }
}

export function compareWorkingTrees(
  before: WorkingTreeSnapshot | null,
  after: WorkingTreeSnapshot | null
): string[] | null {
  if (!before || !after || before.root !== after.root) return null;
  return [...new Set([...before.entries.keys(), ...after.entries.keys()])]
    .filter((file) => before.entries.get(file) !== after.entries.get(file))
    .sort();
}

export async function collectGitSummary(cwd: string): Promise<string> {
  const gitCommands = [
    execFileAsync("git", ["status", "--short"], { cwd, timeout: 10_000 }),
    execFileAsync("git", ["diff", "--stat"], { cwd, timeout: 10_000 }),
  ];
  try {
    const [statusRes, diffRes] = await Promise.all(gitCommands);

    const sections: string[] = [];
    const statusOut = statusRes.stdout.trim();
    const diffOut = diffRes.stdout.trim();

    if (statusOut) {
      sections.push(`[git status --short]\n${statusOut}`);
    }
    if (diffOut) {
      sections.push(`[git diff --stat]\n${diffOut}`);
    }

    return sections.length > 0
      ? sections.join("\n\n")
      : "No uncommitted changes detected.";
  } catch (error) {
    // On Windows, a sibling Git process can still hold the working directory open.
    await Promise.allSettled(gitCommands);
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("not a git repository")) {
      return "Not a Git repository (skipped git diff summary).";
    }
    return `Unable to collect git summary: ${message}`;
  }
}
