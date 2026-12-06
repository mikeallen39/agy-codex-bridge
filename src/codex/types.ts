export type SandboxMode = "read-only" | "workspace-write";
export type ReasoningEffort = "low" | "medium" | "high";

export interface CodexTaskRequest {
  task: string;
  cwd: string;
  acceptanceCriteria?: string;
  targetFiles?: string[];
  sandbox?: SandboxMode;
  reasoningEffort?: ReasoningEffort;
  ephemeral?: boolean;
  timeoutSec?: number;
}

export interface CodexResumeRequest {
  sessionId: string;
  prompt: string;
  cwd: string;
  sandbox?: SandboxMode;
  reasoningEffort?: ReasoningEffort;
  timeoutSec?: number;
}

export interface CodexReviewRequest {
  cwd: string;
  baseBranch?: string;
  commit?: string;
  title?: string;
  timeoutSec?: number;
}

export interface CodexExecResult {
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
  gitSummary: string;
  command: string[];
  sessionId: string | null;
  commands: CodexCommandEvidence[];
  changedFiles: string[] | null;
}

export interface CodexCommandEvidence {
  command: string;
  exit_code: number | null;
  status: "completed" | "failed" | "declined";
}

export type AsyncJobStatus = "running" | "completed" | "failed" | "timed_out";

export interface AsyncCodexJob {
  id: string;
  task: string;
  cwd: string;
  status: AsyncJobStatus;
  startedAt: string;
  finishedAt?: string;
  result?: CodexExecResult;
  error?: string;
}
