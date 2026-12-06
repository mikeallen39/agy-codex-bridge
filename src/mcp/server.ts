import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { formatExecResultForMcp } from "../codex/adapter.js";
import { CodexJobManager } from "../codex/runner.js";
import type { CodexExecResult } from "../codex/types.js";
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

export async function startMcpServer(): Promise<void> {
  const allowedRoots = parseAllowedRootsFromEnv(
    process.env.CODEX_BRIDGE_ALLOWED_ROOTS
  );
  const manager = new CodexJobManager();

  const server = new McpServer({
    name: "agy-codex-bridge",
    version: "0.1.0",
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
    },
    async (params) => {
      try {
        const safeCwd = validateWorkingDirectory(params.cwd, { allowedRoots });
        const job = manager.startAsync({
          task: params.task,
          cwd: safeCwd,
          acceptanceCriteria: params.acceptance_criteria,
          targetFiles: params.target_files,
          sandbox: params.sandbox,
          reasoningEffort: params.reasoning_effort,
          ephemeral: params.ephemeral,
          timeoutSec: params.timeout_sec,
        });

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  job_id: job.id,
                  status: job.status,
                  started_at: job.startedAt,
                  cwd: job.cwd,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `Failed to start async Codex task: ${msg}` }],
          isError: true,
        };
      }
    }
  );

  server.tool(
    "get_codex_task_status",
    "Check the status and output of an asynchronous Codex task started via start_codex_task.",
    {
      job_id: z.string().min(1).describe("The job_id returned by start_codex_task."),
    },
    async ({ job_id }) => {
      const job = manager.getJob(job_id);
      if (!job) {
        return {
          content: [{ type: "text", text: `Job not found: ${job_id}` }],
          isError: true,
        };
      }

      if (job.status === "running") {
        return {
          content: [
            {
              type: "text",
              text: `Job ${job.id} is still running (started at ${job.startedAt}).`,
            },
          ],
        };
      }

      if (job.error) {
        return {
          content: [{ type: "text", text: `Job ${job.id} failed: ${job.error}` }],
          isError: true,
        };
      }

      if (job.result) {
        const response = executionResponse(job.result);
        return {
          ...response,
          structuredContent: { ...response.structuredContent, job_id: job.id, status: job.status },
        };
      }
      return {
        content: [{ type: "text", text: `Job ${job.id} finished with status: ${job.status}` }],
        isError: job.status !== "completed",
      };
    }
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
  console.error("[agy-codex-bridge] MCP server running on stdio.");
}
