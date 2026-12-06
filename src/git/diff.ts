import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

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
