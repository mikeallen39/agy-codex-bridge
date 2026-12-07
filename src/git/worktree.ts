import { execFile } from "node:child_process";
import { mkdtemp, realpath, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, timeout: 30_000, maxBuffer: 1024 * 1024 });
  return stdout.trimEnd();
}

export async function worktreeRoot(cwd: string): Promise<string> {
  return git(cwd, "rev-parse", "--show-toplevel");
}

export interface JobWorktree {
  root: string;
  directory: string;
  cwd: string;
  branch: string;
  base: string;
  reviewed?: MergeCandidate;
  merged?: string;
}

export interface MergeCandidate {
  commit: string;
  targetHead: string;
  worktreeHead: string;
}

export async function createJobWorktree(root: string, cwd: string): Promise<JobWorktree> {
  const branch = await git(root, "branch", "--show-current");
  const base = await git(root, "rev-parse", "--verify", "HEAD");
  const relative = path.relative(root, cwd);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("The working directory must be inside the source repository.");
  }
  const directory = await mkdtemp(path.join(os.tmpdir(), "agy-codex-worktree-"));
  try {
    await git(root, "worktree", "add", "--detach", "--", directory, base);
  } catch (error) {
    await rmdir(directory).catch(() => {});
    throw error;
  }
  try {
    const resolvedRoot = await realpath(directory);
    const resolvedCwd = await realpath(path.join(directory, relative));
    const contained = path.relative(resolvedRoot, resolvedCwd);
    if (contained === ".." || contained.startsWith(`..${path.sep}`) || path.isAbsolute(contained)) {
      throw new Error("The selected directory resolves outside the isolated worktree.");
    }
    return { root, directory, cwd: resolvedCwd, branch, base };
  } catch (error) {
    await git(root, "worktree", "remove", "--", directory).catch(() => {});
    throw new Error("The selected working directory must exist inside the committed worktree.", { cause: error });
  }
}

async function detached(worktree: JobWorktree): Promise<void> {
  if (await git(worktree.directory, "branch", "--show-current")) {
    throw new Error("The job worktree must remain detached.");
  }
}

export async function snapshotWorktree(worktree: JobWorktree): Promise<string> {
  await detached(worktree);
  await git(worktree.directory, "add", "-A", "--", ".");
  const tree = await git(worktree.directory, "write-tree");
  const baseTree = await git(worktree.directory, "rev-parse", `${worktree.base}^{tree}`);
  if (tree === baseTree) throw new Error("The job has no changes to review.");
  const head = await git(worktree.directory, "rev-parse", "HEAD");
  const parent = await git(worktree.directory, "rev-parse", "--verify", "HEAD^").catch(() => "");
  if (parent === worktree.base && tree === await git(worktree.directory, "rev-parse", "HEAD^{tree}")) {
    return head;
  }
  const commit = await git(worktree.directory, "commit-tree", tree, "-p", worktree.base, "-m", "Codex worktree changes");
  await git(worktree.directory, "reset", "--soft", commit);
  return commit;
}

export async function prepareWorktreeMerge(worktree: JobWorktree): Promise<MergeCandidate> {
  const candidate = await snapshotWorktree(worktree);
  if (!worktree.branch || await git(worktree.root, "branch", "--show-current") !== worktree.branch) {
    throw new Error("Check out the original named branch to prepare a merge.");
  }
  const targetHead = await git(worktree.root, "rev-parse", "HEAD");
  if (targetHead === worktree.base) return { commit: candidate, targetHead, worktreeHead: candidate };
  // Compute the combined tree without touching the source branch, index or files.
  const tree = await git(worktree.root, "merge-tree", "--write-tree", targetHead, candidate).catch((error: unknown) => {
    const details = (error as { code?: number; stdout?: string });
    if (details.code !== 1) throw error;
    throw new Error(`The worktree conflicts with the original branch. Resolve it in the isolated worktree.\n${details.stdout?.slice(-2_000) ?? ""}`);
  });
  const commit = await git(worktree.root, "commit-tree", tree, "-p", targetHead, "-p", candidate, "-m", "Merge Codex worktree changes");
  return { commit, targetHead, worktreeHead: candidate };
}

export async function mergeReviewedWorktree(worktree: JobWorktree, reviewedCommit: string): Promise<string> {
  const reviewed = worktree.reviewed;
  if (!reviewed || reviewed.commit !== reviewedCommit) throw new Error("Review this exact merge candidate first.");
  if (worktree.merged) return worktree.merged;
  if (await git(worktree.root, "branch", "--show-current") !== worktree.branch) {
    throw new Error("Check out the original branch before merging.");
  }
  if (await git(worktree.root, "status", "--porcelain", "--untracked-files=all")) {
    throw new Error("The original worktree must be clean before merging.");
  }
  const current = await git(worktree.root, "rev-parse", "HEAD");
  if (current === reviewed.commit) {
    worktree.merged = current;
    return current;
  }
  if (current !== reviewed.targetHead) {
    throw new Error("The original branch changed. Review a new merge candidate.");
  }
  if (await git(worktree.directory, "rev-parse", "HEAD") !== reviewed.worktreeHead
      || await git(worktree.directory, "status", "--porcelain", "--untracked-files=all")) {
    throw new Error("The isolated worktree changed. Review a new merge candidate.");
  }
  await git(worktree.root, "merge", "--ff-only", "--", reviewed.commit);
  worktree.merged = reviewed.commit;
  return reviewed.commit;
}

export async function removeJobWorktree(worktree: JobWorktree): Promise<void> {
  const directory = await realpath(worktree.directory);
  const tempRoot = await realpath(os.tmpdir());
  if (path.relative(tempRoot, path.dirname(directory)) !== "" || !path.basename(directory).startsWith("agy-codex-worktree-")) {
    throw new Error("Refusing to remove a path outside bridge-managed temporary worktrees.");
  }
  const clean = !await git(worktree.directory, "status", "--porcelain", "--untracked-files=all");
  const head = await git(worktree.directory, "rev-parse", "HEAD");
  const integrated = worktree.merged
    && await git(worktree.root, "merge-base", "--is-ancestor", head, worktree.merged).then(() => true, () => false);
  if (!clean || (head !== worktree.base && !integrated)) {
    throw new Error("The worktree contains unpublished changes. Preserve or merge them before removing it.");
  }
  await git(worktree.root, "worktree", "remove", "--", worktree.directory);
}
