import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectGitSummary } from "../src/git/diff.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-bridge-diff-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("collectGitSummary", () => {
  it("returns a clean fallback message for non-git directories", async () => {
    const dir = makeTempDir();
    const summary = await collectGitSummary(dir);
    expect(summary).toContain("Not a Git repository");
  });

  it("captures modified and untracked files in a git repository", async () => {
    const dir = makeTempDir();
    execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
    fs.writeFileSync(path.join(dir, "hello.txt"), "hello world\n", "utf8");

    const summary = await collectGitSummary(dir);
    expect(summary).toContain("hello.txt");
  });
});
