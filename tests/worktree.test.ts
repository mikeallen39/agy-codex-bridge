import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createJobWorktree, mergeReviewedWorktree, prepareWorktreeMerge, removeJobWorktree } from "../src/git/worktree.js";

it("isolates parallel edits and merges only the reviewed candidate for the current branch", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "agy-test-repo-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  try {
    git("init", "-b", "main");
    git("config", "user.name", "Bridge Test");
    git("config", "user.email", "test@example.invalid");
    git("commit", "--allow-empty", "-m", "Base");
    const first = await createJobWorktree(root, root);
    const second = await createJobWorktree(root, root);
    expect(first.base).toBe(second.base);
    await writeFile(path.join(first.directory, "first.txt"), "first");
    await writeFile(path.join(second.directory, "second.txt"), "second");
    await expect(readFile(path.join(second.directory, "first.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(removeJobWorktree(first)).rejects.toThrow("unpublished changes");

    first.reviewed = await prepareWorktreeMerge(first);
    second.reviewed = await prepareWorktreeMerge(second);
    await expect(mergeReviewedWorktree(first, second.reviewed.commit)).rejects.toThrow("exact merge candidate");
    await writeFile(path.join(first.directory, "first.txt"), "changed after review");
    await expect(mergeReviewedWorktree(first, first.reviewed.commit)).rejects.toThrow("isolated worktree changed");
    await writeFile(path.join(first.directory, "first.txt"), "first");
    await mergeReviewedWorktree(first, first.reviewed.commit);
    await expect(mergeReviewedWorktree(second, second.reviewed.commit)).rejects.toThrow("original branch changed");
    second.reviewed = await prepareWorktreeMerge(second);
    await mergeReviewedWorktree(second, second.reviewed.commit);
    expect(await readFile(path.join(root, "first.txt"), "utf8")).toBe("first");
    expect(await readFile(path.join(root, "second.txt"), "utf8")).toBe("second");
    await removeJobWorktree(first);
    await removeJobWorktree(second);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 20_000);
