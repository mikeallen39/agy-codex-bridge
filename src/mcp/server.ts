import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { formatExecResultForMcp } from "../codex/adapter.js";
import { CodexJobManager, type Job } from "../codex/jobs.js";
import type { CodexExecResult } from "../codex/types.js";
import { createRunJournal } from "../monitor/journal.js";
import { BRIDGE_VERSION } from "../version.js";
import { worktreeRoot } from "../git/worktree.js";
import {
  parseAllowedRootsFromEnv,
  validateWorkingDirectory,
} from "../security/guard.js";

function executionResponse(result: CodexExecResult) {
  return {
    content: [{ type: "text" as const, text: formatExecResultForMcp(result) }],
    structuredContent: {
      exit_code: result.exitCode,
      timed_out: result.timedOut,
      duration_ms: result.durationMs,
      session_id: result.sessionId,
      commands: result.commands,
      changed_files: result.changedFiles,
    },
    isError: result.timedOut || result.exitCode !== 0,
  };
}

function jsonResponse(data: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }], structuredContent: data };
}

function jobResponse(job: Job, includeResult = true) {
  const data = {
    job_id: job.id,
    status: job.status,
    cwd: job.cwd,
    backend: job.backend,
    turn: job.turn,
    revision: job.revision,
    started_at: job.startedAt,
    finished_at: job.finishedAt,
    elapsed_ms: Date.parse(job.finishedAt ?? new Date().toISOString()) - Date.parse(job.startedAt),
    last_activity_at: job.progress.at(-1)?.at ?? job.startedAt,
    session_id: job.sessionId ?? null,
    checkpoint: job.checkpoint,
    recent_progress: job.progress,
    pending_decisions: job.decisions,
    error: job.error,
    worktree: job.worktree && {
      path: job.worktree.directory,
      base_commit: job.worktree.base,
      original_branch: job.worktree.branch,
      reviewed_commit: job.worktree.reviewed?.commit,
      merged_commit: job.worktree.merged,
    },
  };
  if (!includeResult || !job.result) {
    return { ...jsonResponse(data), isError: job.status === "failed" };
  }
  const response = executionResponse(job.result);
  return {
    content: [...response.content, ...jsonResponse(data).content],
    structuredContent: { ...response.structuredContent, ...data },
    isError: job.status === "failed" || job.status === "timed_out",
  };
}

function jobTool<T extends unknown[], R>(handler: (...args: T) => Promise<R> | R) {
  return async (...args: T) => {
    try {
      return await handler(...args);
    } catch (err) {
      return { content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }], isError: true };
    }
  };
}

export async function startMcpServer(): Promise<void> {
  const allowedRoots = parseAllowedRootsFromEnv(
    process.env.CODEX_BRIDGE_ALLOWED_ROOTS
  );
  const manager = new CodexJobManager(process.env.CODEX_BRIDGE_MONITOR === "off" ? undefined : createRunJournal());

  const server = new McpServer({
    name: "agy-codex-bridge",
    version: BRIDGE_VERSION,
  });

  server.tool(
    "run_codex_task",
    "Delegate a well-scoped coding or verification subtask to OpenAI Codex CLI (synchronous) and return Codex output plus Git diff summary.",
    {
      task: z.string().min(1).describe("Clear description of the implementation subtask."),
      cwd: z.string().min(1).describe("Absolute path to the target project workspace."),
      acceptance_criteria: z
        .string()
        .optional()
        .describe("Concrete acceptance criteria or test commands to verify success."),
      target_files: z
        .array(z.string())
        .optional()
        .describe("Optional list of key files to focus on."),
      sandbox: z
        .enum(["read-only", "workspace-write"])
        .default("workspace-write")
        .describe("Codex sandbox permission mode."),
      reasoning_effort: z
        .enum(["low", "medium", "high"])
        .default("medium")
        .describe("Codex reasoning effort level."),
      ephemeral: z
        .boolean()
        .default(true)
        .describe("If true, do not persist Codex session logs to disk."),
      timeout_sec: z
        .number()
        .int()
        .min(30)
        .max(900)
        .default(300)
        .describe("Hard timeout in seconds."),
    },
    async (params) => {
      try {
        const safeCwd = validateWorkingDirectory(params.cwd, { allowedRoots });
        const result = await manager.executeSync({
          task: params.task,
          cwd: safeCwd,
          acceptanceCriteria: params.acceptance_criteria,
          targetFiles: params.target_files,
          sandbox: params.sandbox,
          reasoningEffort: params.reasoning_effort,
          ephemeral: params.ephemeral,
          timeoutSec: params.timeout_sec,
        });

        return executionResponse(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `Failed to execute Codex task: ${msg}` }],
          isError: true,
        };
      }
    }
  );

  server.tool(
    "start_codex_task",
    "Start a long-running Codex coding task asynchronously in the background and return a job_id immediately.",
    {
      task: z.string().min(1).describe("Clear description of the implementation subtask."),
      cwd: z.string().min(1).describe("Absolute path to the target project workspace."),
      acceptance_criteria: z.string().optional(),
      target_files: z.array(z.string()).optional(),
      sandbox: z.enum(["read-only", "workspace-write"]).default("workspace-write"),
      reasoning_effort: z.enum(["low", "medium", "high"]).default("medium"),
      ephemeral: z.boolean().default(true),
      timeout_sec: z.number().int().min(30).max(1800).default(600),
      backend: z.enum(["exec", "app-server"]).default("exec"),
      checkpoint_conditions: z.array(z.string().trim().min(1).max(1_000)).max(10).optional(),
      isolate_worktree: z.boolean().default(false),
    },
    async (params) => {
      try {
        const safeCwd = validateWorkingDirectory(params.cwd, { allowedRoots });
        const repositoryRoot = params.isolate_worktree
          ? validateWorkingDirectory(await worktreeRoot(safeCwd), { allowedRoots })
          : undefined;
        const job = await manager.startAsync({
          task: params.task,
          cwd: safeCwd,
          acceptanceCriteria: params.acceptance_criteria,
          targetFiles: params.target_files,
          sandbox: params.sandbox,
          reasoningEffort: params.reasoning_effort,
          ephemeral: params.ephemeral,
          timeoutSec: params.timeout_sec,
          checkpointConditions: params.checkpoint_conditions,
        }, { backend: params.backend, repositoryRoot });
        return jobResponse(job, false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `Failed to start async Codex task: ${msg}` }],
          isError: true,
        };
      }
    }
  );

  const jobId = z.string().min(1).describe("The job_id returned by start_codex_task.");
  server.tool(
    "get_codex_task_status",
    "Read progress, pending decisions or final evidence for an asynchronous job. Optionally wait for a change.",
    {
      job_id: jobId,
      wait_sec: z.number().int().min(0).max(20).default(0),
      after_revision: z.number().int().min(0).optional(),
    },
    jobTool(async ({ job_id, wait_sec, after_revision }) => jobResponse(await manager.status(job_id, wait_sec, after_revision)))
  );

  server.tool(
    "cancel_codex_task",
    "Request cancellation of an active job. Poll until cancelled and inspect any partial changes.",
    { job_id: jobId },
    jobTool(({ job_id }) => jobResponse(manager.cancel(job_id)))
  );

  server.tool(
    "continue_codex_task",
    "Start another asynchronous turn in a saved job, using its original backend and workspace.",
    { job_id: jobId, prompt: z.string().trim().min(1) },
    jobTool(({ job_id, prompt }) => jobResponse(manager.continue(job_id, prompt), false))
  );

  server.tool(
    "steer_codex_task",
    "Send new instructions to the active turn of an App Server job.",
    { job_id: jobId, instruction: z.string().trim().min(1) },
    jobTool(async ({ job_id, instruction }) => jobResponse(await manager.steer(job_id, instruction), false))
  );

  server.tool(
    "respond_to_codex_decision",
    "Relay an explicit user decision or answers to a pending App Server request. Never assume approval.",
    {
      job_id: jobId,
      decision_id: z.string().min(1),
      decision: z.enum(["accept", "decline", "cancel"]).optional(),
      answers: z.record(z.array(z.string().min(1)).min(1)).optional(),
    },
    { destructiveHint: true },
    jobTool(({ job_id, decision_id, decision, answers }) =>
      jobResponse(manager.respond(job_id, decision_id, { decision, answers }), false))
  );

  server.tool(
    "review_codex_worktree",
    "Prepare the exact merge candidate for a completed isolated job and ask Codex to review its diff.",
    { job_id: jobId },
    jobTool(async ({ job_id }) => {
      const { result, candidate, reviewReady } = await manager.reviewWorktree(job_id);
      const response = executionResponse(result);
      const details = jsonResponse({
        job_id, review_ready: reviewReady, reviewed_commit: candidate.commit, target_head: candidate.targetHead,
      });
      return { content: [...response.content, ...details.content], structuredContent: { ...response.structuredContent, ...details.structuredContent }, isError: !reviewReady };
    })
  );

  server.tool(
    "merge_codex_worktree",
    "Apply an explicitly user-approved reviewed commit to the original branch, provided the branch and reviewed candidate are unchanged.",
    { job_id: jobId, reviewed_commit: z.string().regex(/^[a-f0-9]{40}$|^[a-f0-9]{64}$/), user_approved: z.literal(true) },
    { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    jobTool(async ({ job_id, reviewed_commit }) =>
      jsonResponse({ job_id, merged_commit: await manager.mergeWorktree(job_id, reviewed_commit) }))
  );

  server.tool(
    "remove_codex_worktree",
    "Remove a finished isolated worktree if it is clean and its changes have been merged.",
    { job_id: jobId },
    { destructiveHint: true, openWorldHint: false },
    jobTool(async ({ job_id }) => {
      await manager.removeWorktree(job_id);
      return jsonResponse({ job_id, removed: true });
    })
  );

  server.tool(
    "resume_codex_task",
    "Resume an existing non-ephemeral Codex session using `codex exec resume <session_id>` for follow-up fixes.",
    {
      session_id: z.string().min(1).describe("Codex session ID to resume."),
      prompt: z.string().min(1).describe("Follow-up instructions for Codex."),
      cwd: z.string().min(1).describe("Absolute path to the target project workspace."),
      sandbox: z.enum(["read-only", "workspace-write"]).default("workspace-write"),
      reasoning_effort: z.enum(["low", "medium", "high"]).default("medium"),
      timeout_sec: z.number().int().min(30).max(900).default(300),
    },
    async (params) => {
      try {
        const safeCwd = validateWorkingDirectory(params.cwd, { allowedRoots });
        const result = await manager.resumeSync({
          sessionId: params.session_id,
          prompt: params.prompt,
          cwd: safeCwd,
          sandbox: params.sandbox,
          reasoningEffort: params.reasoning_effort,
          timeoutSec: params.timeout_sec,
        });

        return executionResponse(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `Failed to resume Codex session: ${msg}` }],
          isError: true,
        };
      }
    }
  );

  server.tool(
    "review_changes_with_codex",
    "Run `codex review` on uncommitted changes, a base branch diff, or a specific commit.",
    {
      cwd: z.string().min(1).describe("Absolute path to the target project workspace."),
      base_branch: z.string().optional().describe("Optional base branch to diff against."),
      commit: z.string().optional().describe("Optional specific commit SHA to review."),
      title: z.string().optional().describe("Optional title for the review summary."),
    },
    async (params) => {
      try {
        const safeCwd = validateWorkingDirectory(params.cwd, { allowedRoots });
        const result = await manager.reviewSync({
          cwd: safeCwd,
          baseBranch: params.base_branch,
          commit: params.commit,
          title: params.title,
        });

        return executionResponse(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `Failed to run codex review: ${msg}` }],
          isError: true,
        };
      }
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  server.server.onclose = () => manager.shutdown();
  process.stdin.once("end", () => manager.shutdown());
  console.error("[agy-codex-bridge] MCP server running on stdio.");
}
