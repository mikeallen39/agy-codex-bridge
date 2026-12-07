import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { createInterface } from "node:readline";
import { captureWorkingTree, collectGitSummary, compareWorkingTrees } from "../git/diff.js";
import {
  buildExecArgs,
  buildResumeArgs,
  buildReviewArgs,
} from "./adapter.js";
import { CodexEventReader } from "./events.js";
import { resolveCodexExecutable } from "./executable.js";
import type {
  AsyncCodexJob,
  CodexExecResult,
  CodexResumeRequest,
  CodexReviewRequest,
  CodexTaskRequest,
} from "./types.js";

const DEFAULT_TIMEOUT_SEC = 300;
const MAX_BUFFER_CHARS = 250_000;

function appendBounded(current: string, chunk: string): string {
  const next = current + chunk;
  if (next.length <= MAX_BUFFER_CHARS) return next;
  return next.slice(next.length - MAX_BUFFER_CHARS);
}

export async function runCodexCommand(
  args: string[],
  cwd: string,
  timeoutSec: number = DEFAULT_TIMEOUT_SEC,
  codexBin: string = resolveCodexExecutable()
): Promise<CodexExecResult> {
  const before = await captureWorkingTree(cwd);
  const startedAt = Date.now();

  return new Promise<CodexExecResult>((resolve, reject) => {
    const child = spawn(codexBin, args, {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!child.killed) {
          child.kill("SIGKILL");
        }
      }, 5_000).unref();
    }, timeoutSec * 1000);

    const events = args[0] === "exec" && args.includes("--json") ? new CodexEventReader() : null;
    if (events) {
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      lines.on("line", (line) => {
        if (!events.read(line)) stdout = appendBounded(stdout, `${line}\n`);
      });
    } else {
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout = appendBounded(stdout, chunk);
      });
    }
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = appendBounded(stderr, chunk);
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", async (code) => {
      clearTimeout(timer);
      const durationMs = Date.now() - startedAt;
      const [gitSummary, after] = await Promise.all([
        collectGitSummary(cwd),
        captureWorkingTree(cwd),
      ]);
      resolve({
        exitCode: code,
        timedOut,
        stdout: appendBounded(stdout, events?.finalMessage ?? ""),
        stderr: events?.lastError ? appendBounded(stderr, `\n${events.lastError}`) : stderr,
        durationMs,
        gitSummary,
        command: [codexBin, ...args],
        sessionId: args[1] === "resume" || !args.includes("--ephemeral")
          ? events?.sessionId ?? null
          : null,
        commands: events?.commands ?? [],
        changedFiles: compareWorkingTrees(before, after),
      });
    });
  });
}

export class CodexJobManager {
  private jobs = new Map<string, AsyncCodexJob>();

  async executeSync(req: CodexTaskRequest): Promise<CodexExecResult> {
    const args = buildExecArgs(req);
    return runCodexCommand(args, req.cwd, req.timeoutSec ?? DEFAULT_TIMEOUT_SEC);
  }

  async resumeSync(req: CodexResumeRequest): Promise<CodexExecResult> {
    const args = buildResumeArgs(req);
    return runCodexCommand(args, req.cwd, req.timeoutSec ?? DEFAULT_TIMEOUT_SEC);
  }

  async reviewSync(req: CodexReviewRequest): Promise<CodexExecResult> {
    const args = buildReviewArgs(req);
    return runCodexCommand(args, req.cwd, req.timeoutSec ?? 180);
  }

  startAsync(req: CodexTaskRequest): AsyncCodexJob {
    const id = `codex_${crypto.randomBytes(6).toString("hex")}`;
    const job: AsyncCodexJob = {
      id,
      task: req.task,
      cwd: req.cwd,
      status: "running",
      startedAt: new Date().toISOString(),
    };
    this.jobs.set(id, job);

    const args = buildExecArgs(req);
    void runCodexCommand(args, req.cwd, req.timeoutSec ?? 600)
      .then((result) => {
        job.finishedAt = new Date().toISOString();
        job.result = result;
        if (result.timedOut) {
          job.status = "timed_out";
        } else if (result.exitCode === 0) {
          job.status = "completed";
        } else {
          job.status = "failed";
        }
      })
      .catch((err) => {
        job.finishedAt = new Date().toISOString();
        job.status = "failed";
        job.error = err instanceof Error ? err.message : String(err);
      });

    return job;
  }

  getJob(jobId: string): AsyncCodexJob | undefined {
    return this.jobs.get(jobId);
  }

  listJobs(): AsyncCodexJob[] {
    return Array.from(this.jobs.values());
  }
}
