import type {
  CodexExecResult,
  CodexResumeRequest,
  CodexReviewRequest,
  CodexTaskRequest,
} from "./types.js";

/**
 * Build a structured task prompt so Antigravity's plan and acceptance criteria
 * are preserved cleanly when handed off to Codex CLI.
 */
export function buildStructuredPrompt(req: CodexTaskRequest): string {
  const sections: string[] = [`## Task Goal\n${req.task.trim()}`];

  if (req.targetFiles && req.targetFiles.length > 0) {
    const fileList = req.targetFiles.map((f) => `- ${f}`).join("\n");
    sections.push(`## Target Files\n${fileList}`);
  }

  if (req.acceptanceCriteria && req.acceptanceCriteria.trim()) {
    sections.push(`## Acceptance Criteria\n${req.acceptanceCriteria.trim()}`);
  }

  sections.push(
    [
      "## Execution Instructions",
      "- Implement the requested changes directly in the workspace.",
      "- Run relevant tests or checks to verify your changes.",
      "- End with a concise summary of modified files, verification results, and any remaining risks.",
    ].join("\n")
  );

  appendCheckpointInstructions(sections, req.checkpointConditions);
  return sections.join("\n\n");
}

export function appendCheckpointInstructions(sections: string[], conditions?: string[]): void {
  if (!conditions?.length) return;
  sections.push([
    "## When to hand control back",
    ...conditions.map((condition) => `- ${condition}`),
    "If a condition requires a decision, stop this turn. Begin your final reply with",
    "BRIDGE_NEEDS_INPUT: followed by the decision needed, the evidence, and any current changes.",
  ].join("\n"));
}

/**
 * Build CLI arguments for `codex exec`.
 * Uses `--sandbox workspace-write` (replacing deprecated `--full-auto`)
 * and `-c model_reasoning_effort=<level>`.
 */
export function buildExecArgs(req: CodexTaskRequest): string[] {
  const sandbox = req.sandbox ?? "workspace-write";
  const reasoningEffort = req.reasoningEffort ?? "medium";
  const ephemeral = req.ephemeral ?? true;

  const args: string[] = [
    "exec",
    "--sandbox",
    sandbox,
    "--skip-git-repo-check",
    "--json",
    "-c",
    `model_reasoning_effort=${reasoningEffort}`,
  ];

  if (ephemeral) {
    args.push("--ephemeral");
  }

  args.push(buildStructuredPrompt(req));
  return args;
}

/**
 * Build CLI arguments for `codex exec resume <session_id>`.
 */
export function buildResumeArgs(req: CodexResumeRequest): string[] {
  const sandbox = req.sandbox ?? "workspace-write";
  const reasoningEffort = req.reasoningEffort ?? "medium";

  return [
    "exec",
    "resume",
    "--skip-git-repo-check",
    "--json",
    "-c",
    `sandbox_mode=${JSON.stringify(sandbox)}`,
    "-c",
    `model_reasoning_effort=${reasoningEffort}`,
    "--",
    req.sessionId,
    req.prompt.trim(),
  ];
}

/**
 * Build CLI arguments for `codex review`.
 */
export function buildReviewArgs(req: CodexReviewRequest): string[] {
  const args = ["review"];

  if (req.commit && req.commit.trim()) {
    args.push("--commit", req.commit.trim());
  } else if (req.baseBranch && req.baseBranch.trim()) {
    args.push("--base", req.baseBranch.trim());
  } else {
    args.push("--uncommitted");
  }

  if (req.title && req.title.trim()) {
    args.push("--title", req.title.trim());
  }

  return args;
}

export function formatExecResultForMcp(result: CodexExecResult): string {
  const stderrLines = result.stderr.trim().split(/\r?\n/).filter(Boolean);
  const stderrTail = stderrLines.slice(-25).join("\n");
  const seconds = (result.durationMs / 1000).toFixed(1);

  const statusLine = result.timedOut
    ? `TIMED OUT after ${seconds}s`
    : `Exit Code: ${result.exitCode ?? "null"} (${seconds}s)`;

  const sections = [
    `### Execution Status: ${statusLine}`,
    ...(result.sessionId ? [`Session ID: ${result.sessionId}`] : []),
    `### Codex Output\n${result.stdout.trim() || "(no stdout)"}`,
  ];
  if (result.commands.length) {
    const commands = result.commands.map(({ command, exit_code, status }) =>
      `- ${JSON.stringify(command)} (exit ${exit_code ?? "unknown"}, ${status})`
    );
    sections.push(`### Observed Commands\n${commands.join("\n")}`);
  }
  if (result.changedFiles !== null) {
    const files = result.changedFiles.map((file) => `- ${JSON.stringify(file)}`);
    sections.push(`### Working Tree Changes During This Run\n${files.join("\n") || "(none)"}`);
  }
  sections.push(
    `### Git Workspace Summary\n${result.gitSummary}`,
    `### Progress / Diagnostic Log (stderr tail)\n${stderrTail || "(none)"}`
  );
  return sections.join("\n\n");
}
