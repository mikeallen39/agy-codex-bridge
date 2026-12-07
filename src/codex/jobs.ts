import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  createJobWorktree, mergeReviewedWorktree, prepareWorktreeMerge, removeJobWorktree, type JobWorktree,
} from "../git/worktree.js";
import { monitorEvidence, monitorProgress, type RunJournal, type RunWriter } from "../monitor/journal.js";
import { appendCheckpointInstructions, buildExecArgs, buildResumeArgs, buildReviewArgs, buildStructuredPrompt } from "./adapter.js";
import { runAppServerTurn, type AppServerControls } from "./app-server.js";
import { runCodexCommand } from "./runner.js";
import type {
  AsyncCodexJob, CodexDecision, CodexDecisionAnswer, CodexProgress, CodexResumeRequest,
  CodexReviewRequest, CodexTaskRequest,
} from "./types.js";

type Backend = "exec" | "app-server";
interface StartOptions {
  backend?: Backend;
  repositoryRoot?: string;
}

export interface Job extends AsyncCodexJob {
  revision: number;
  turn: number;
  backend: Backend;
  worktree?: JobWorktree;
}

interface Record {
  job: Job;
  request: CodexTaskRequest;
  changed: EventEmitter;
  controller?: AbortController;
  controls?: AppServerControls;
  worktreeOperation?: boolean;
  write?: RunWriter;
}

export class CodexJobManager {
  private readonly jobs = new Map<string, Record>();
  private readonly merging = new Set<string>();

  constructor(private readonly journal?: RunJournal) {}

  executeSync(req: CodexTaskRequest) {
    return this.runSync("Task", buildExecArgs(req), req.cwd, req.timeoutSec, req.ephemeral === false);
  }

  resumeSync(req: CodexResumeRequest) {
    for (const record of this.jobs.values()) {
      if (record.job.sessionId === req.sessionId && (record.controller || record.job.worktree)) {
        throw new Error("Use continue_codex_task with the tracked job ID and workspace.");
      }
    }
    return this.runSync("Resume", buildResumeArgs(req), req.cwd, req.timeoutSec, true);
  }

  reviewSync(req: CodexReviewRequest) {
    return this.runSync("Review", buildReviewArgs(req), req.cwd, req.timeoutSec ?? 180);
  }

  private async runSync(operation: string, args: string[], cwd: string, timeoutSec?: number, outputAllowed = false) {
    const write = this.journal?.(`run_${randomBytes(6).toString("hex")}`);
    const includeOutput = outputAllowed && process.env.CODEX_BRIDGE_MONITOR_OUTPUT === "1";
    write?.({ type: "started", cwd, project: cwd, backend: "exec", turn: 1, operation, writerPid: process.pid });
    try {
      const result = await runCodexCommand(args, cwd, timeoutSec, undefined, {
        onProgress: (progress) => write?.({ type: "progress", progress: monitorProgress(progress, includeOutput) }),
        onSession: (sessionId) => write?.({ type: "session", sessionId }),
        onSpawn: (pid) => write?.({ type: "process", pid }),
      });
      const status = result.timedOut ? "timed_out" : result.exitCode === 0 ? "completed" : "failed";
      write?.({ type: "finished", status, evidence: monitorEvidence(result, includeOutput) });
      return result;
    } catch (error) {
      write?.({ type: "finished", status: "failed" });
      throw error;
    }
  }

  async startAsync(req: CodexTaskRequest, options: StartOptions = {}): Promise<Job> {
    const worktree = options.repositoryRoot ? await createJobWorktree(options.repositoryRoot, req.cwd) : undefined;
    const cwd = worktree?.cwd ?? req.cwd;
    const job: Job = {
      id: `codex_${randomBytes(6).toString("hex")}`,
      task: req.task,
      cwd,
      startedAt: new Date().toISOString(),
      status: "running",
      progress: [],
      decisions: [],
      backend: options.backend ?? "exec",
      revision: 0,
      turn: 0,
      worktree,
    };
    const record = {
      job,
      request: { ...req, cwd, ephemeral: req.checkpointConditions?.length ? false : req.ephemeral ?? true },
      changed: new EventEmitter(),
      write: this.journal?.(job.id),
    };
    record.changed.setMaxListeners(0);
    this.jobs.set(job.id, record);
    this.launch(record);
    return job;
  }

  private get(id: string): Record {
    const record = this.jobs.get(id);
    if (!record) throw new Error(`Job not found: ${id}`);
    return record;
  }

  private notify(record: Record): void {
    record.job.revision++;
    record.changed.emit("change");
  }

  private launch(record: Record, followUp?: string): void {
    const { job, request, write } = record;
    const controller = new AbortController();
    record.controller = controller;
    const previousSession = followUp ? job.sessionId : undefined;
    job.turn++;
    job.startedAt = new Date().toISOString();
    job.finishedAt = undefined;
    job.result = undefined;
    job.error = undefined;
    job.checkpoint = undefined;
    job.progress = [];
    job.decisions = [];
    job.status = "running";
    const includeOutput = request.ephemeral === false && process.env.CODEX_BRIDGE_MONITOR_OUTPUT === "1";
    write?.({
      type: "started", cwd: job.cwd, project: job.worktree?.root ?? job.cwd, backend: job.backend,
      turn: job.turn, operation: "Task", writerPid: process.pid,
    });
    const onProgress = (progress: CodexProgress) => {
      if (job.progress.length >= 25) job.progress.shift();
      job.progress.push(progress);
      write?.({ type: "progress", progress: monitorProgress(progress, includeOutput) });
      this.notify(record);
    };
    const onSession = (sessionId: string) => {
      job.sessionId = sessionId;
      write?.({ type: "session", sessionId });
      this.notify(record);
    };
    const onSpawn = (pid: number) => write?.({ type: "process", pid });
    const signal = controller.signal;
    let prompt = buildStructuredPrompt(request);
    if (followUp) {
      const sections = [followUp];
      appendCheckpointInstructions(sections, request.checkpointConditions);
      prompt = sections.join("\n\n");
    }
    const run = job.backend === "app-server"
      ? runAppServerTurn({
        request, prompt, sessionId: previousSession, signal, onProgress, onSession, onSpawn,
        onControls: (controls) => { record.controls = controls; },
        onDecisions: (decisions: CodexDecision[]) => {
          job.decisions = decisions;
          const next = decisions.length ? "awaiting_decision" : "running";
          if (!signal.aborted && job.status !== next) {
            job.status = next;
            write?.({ type: "state", status: next });
          }
          this.notify(record);
        },
      })
      : runCodexCommand(previousSession
        ? buildResumeArgs({ ...request, sessionId: previousSession, prompt })
        : buildExecArgs(request), job.cwd, request.timeoutSec ?? 600, undefined, { signal, onProgress, onSession, onSpawn });

    void run.then((result) => {
      job.result = result;
      if (result.sessionId) job.sessionId = result.sessionId;
      const checkpoint = request.checkpointConditions?.length
        ? /^BRIDGE_NEEDS_INPUT:\s*(\S[\s\S]*)/.exec(result.stdout.trim())?.[1]
        : undefined;
      if (result.timedOut) job.status = "timed_out";
      else if (signal.aborted) job.status = "cancelled";
      else if (result.exitCode !== 0) job.status = "failed";
      else if (checkpoint) {
        job.checkpoint = checkpoint.slice(0, 4_000);
        job.status = "needs_input";
      } else job.status = "completed";
    }).catch((err) => {
      job.status = signal.aborted ? "cancelled" : "failed";
      if (!signal.aborted) job.error = err instanceof Error ? err.message : String(err);
    }).finally(() => {
      record.controller = undefined;
      record.controls = undefined;
      job.finishedAt = new Date().toISOString();
      job.decisions = [];
      write?.({ type: "finished", status: job.status, evidence: job.result && monitorEvidence(job.result, includeOutput) });
      this.notify(record);
    });
    this.notify(record);
  }

  async status(id: string, waitSeconds = 0, afterRevision?: number): Promise<Job> {
    const record = this.get(id);
    const { job, changed } = record;
    if (waitSeconds && record.controller && (afterRevision === undefined
      ? job.status === "running" || job.status === "cancelling"
      : job.revision <= afterRevision)) {
      await new Promise<void>((resolve) => {
        function ready() {
          clearTimeout(timer);
          changed.off("change", ready);
          resolve();
        }
        const timer = setTimeout(ready, waitSeconds * 1000);
        changed.once("change", ready);
      });
    }
    return job;
  }

  cancel(id: string): Job {
    const record = this.get(id);
    if (record.controller && !record.controller.signal.aborted) {
      record.job.status = "cancelling";
      record.write?.({ type: "state", status: "cancelling" });
      record.controller.abort();
      this.notify(record);
    }
    return record.job;
  }

  shutdown(): void {
    for (const id of this.jobs.keys()) this.cancel(id);
  }

  continue(id: string, prompt: string): Job {
    const record = this.get(id);
    const { job } = record;
    if (record.controller || record.worktreeOperation) throw new Error("Wait for the active job operation to finish.");
    if (job.worktree?.merged) throw new Error("Start a new task after merging the worktree.");
    if (!job.sessionId) throw new Error("The job has no saved Codex session. Start a new task with ephemeral=false.");
    if (job.worktree) job.worktree.reviewed = undefined;
    this.launch(record, prompt);
    return job;
  }

  async steer(id: string, instruction: string): Promise<Job> {
    const record = this.get(id);
    if (!record.controls) throw new Error("Steering requires an active App Server job.");
    await record.controls.steer(instruction);
    return record.job;
  }

  respond(id: string, decisionId: string, answer: CodexDecisionAnswer): Job {
    const record = this.get(id);
    if (!record.controls) throw new Error("Decisions require an active App Server job.");
    record.controls.respond(decisionId, answer);
    return record.job;
  }

  private async useWorktree<T>(id: string, use: (job: Job, worktree: JobWorktree) => Promise<T>): Promise<T> {
    const record = this.get(id);
    const { job } = record;
    if (!job.worktree) throw new Error("This job has no isolated worktree.");
    if (record.controller || record.worktreeOperation) throw new Error("Wait for the active job operation to finish.");
    record.worktreeOperation = true;
    try {
      return await use(job, job.worktree);
    } finally {
      record.worktreeOperation = false;
      this.notify(record);
    }
  }

  reviewWorktree(id: string) {
    return this.useWorktree(id, async (job, worktree) => {
      if (job.status !== "completed" || worktree.merged) throw new Error("Finish the unmerged job before reviewing it.");
      worktree.reviewed = undefined;
      const candidate = await prepareWorktreeMerge(worktree);
      const result = await this.executeSync({
        cwd: worktree.directory,
        sandbox: "read-only",
        task: `Review the exact proposed merge. First run git diff --no-ext-diff --no-textconv ${candidate.targetHead} ${candidate.commit}. `
          + "Report findings with paths and severity, or state that there are no findings. Do not modify files.",
      });
      const inspectedDiff = result.commands.some(({ command, exit_code }) =>
        exit_code === 0 && /\bgit\b.*\bdiff\b/i.test(command)
        && command.includes(candidate.targetHead) && command.includes(candidate.commit));
      if (result.exitCode === 0 && !result.timedOut && result.stdout.trim() && inspectedDiff) {
        worktree.reviewed = candidate;
      }
      return { result, candidate, reviewReady: Boolean(worktree.reviewed) };
    });
  }

  mergeWorktree(id: string, commit: string) {
    return this.useWorktree(id, async (_, worktree) => {
      if (this.merging.has(worktree.root)) throw new Error("A merge is already running in this repository.");
      this.merging.add(worktree.root);
      try {
        return await mergeReviewedWorktree(worktree, commit);
      } finally {
        this.merging.delete(worktree.root);
      }
    });
  }

  removeWorktree(id: string) {
    return this.useWorktree(id, async (job, worktree) => {
      await removeJobWorktree(worktree);
      job.worktree = undefined;
      job.sessionId = undefined;
    });
  }
}
