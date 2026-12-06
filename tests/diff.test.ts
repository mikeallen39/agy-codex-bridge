import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { captureWorkingTree, collectGitSummary, compareWorkingTrees } from "../src/git/diff.js";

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

it("reports changes during the run, including further edits to dirty files", async () => {
  const dir = makeTempDir();
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  const changed = path.join(dir, "already dirty.txt");
  fs.writeFileSync(changed, "first version\n");
  execFileSync("git", ["add", "--", "already dirty.txt"], { cwd: dir });
  fs.writeFileSync(changed, "unstaged before\n");
  fs.writeFileSync(path.join(dir, "untouched.txt"), "an existing edit\n");
  const before = await captureWorkingTree(dir);

  fs.writeFileSync(changed, "unstaged after\n");
  fs.writeFileSync(path.join(dir, "new file.txt"), "a task edit\n");
  const after = await captureWorkingTree(dir);

  expect(compareWorkingTrees(before, after)).toEqual(["already dirty.txt", "new file.txt"]);
});

it("scopes task changes to the requested directory inside a repository", async () => {
  const dir = makeTempDir();
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  const taskDir = path.join(dir, "task folder");
  fs.mkdirSync(taskDir);
  const before = await captureWorkingTree(taskDir);

  fs.writeFileSync(path.join(dir, "outside.txt"), "a separate edit\n");
  fs.writeFileSync(path.join(taskDir, "inside.txt"), "a task edit\n");
  const after = await captureWorkingTree(taskDir);

  expect(compareWorkingTrees(before, after)).toEqual(["task folder/inside.txt"]);
});
