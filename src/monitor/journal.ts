import { appendFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AsyncJobStatus, CodexCommandEvidence, CodexExecResult, CodexProgress } from "../codex/types.js";

export interface RunEvidence {
  exitCode: number | null;
  durationMs: number;
  commands: CodexCommandEvidence[];
  changedFiles: string[] | null;
  gitSummary: string;
  output?: { stdout: string; stderr: string };
}

type RunEventData =
  | { type: "started"; cwd: string; project: string; backend: "exec" | "app-server"; operation: string; turn: number; writerPid: number }
  | { type: "process"; pid: number }
  | { type: "session"; sessionId: string }
  | { type: "progress"; progress: CodexProgress }
  | { type: "state"; status: AsyncJobStatus }
  | { type: "finished"; status: AsyncJobStatus; evidence?: RunEvidence };

export type RunEvent = RunEventData & { at: string };
export type RunWriter = (event: RunEventData) => void;
export type RunJournal = (id: string) => RunWriter;

export function runsDirectory(): string {
  return process.env.CODEX_BRIDGE_RUNS_DIR
    ? path.resolve(process.env.CODEX_BRIDGE_RUNS_DIR)
    : path.join(os.homedir(), ".agy-codex-bridge", "runs");
}

export const runFilePattern = /^(?:codex|run)_[a-f0-9]{12}\.jsonl$/;

export function createRunJournal(directory = runsDirectory()): RunJournal {
  let ready: Promise<unknown> | undefined;
  let reportedFailure = false;
  return (id) => {
    const filename = `${id}.jsonl`;
    if (!runFilePattern.test(filename)) throw new Error("Invalid monitor run ID");
    const file = path.join(directory, filename);
    let pending = Promise.resolve();
    return (event) => {
      const entry = JSON.stringify({ ...event, at: new Date().toISOString() }) + "\n";
      pending = pending.then(async () => {
        ready ??= mkdir(directory, { recursive: true, mode: 0o700 });
        await ready;
        await appendFile(file, entry, { encoding: "utf8", mode: 0o600 });
      }).catch((error: NodeJS.ErrnoException) => {
        ready = undefined;
        if (!reportedFailure) {
          reportedFailure = true;
          console.error(`[agy-codex-bridge] Monitor records unavailable (${error.code ?? "write failed"})`);
        }
      });
    };
  };
}

function redact(value: string): string {
  return value
    .replace(/(\b(?:Bearer|Basic)\s+)[\w./+=%-]+/gi, "$1[redacted]")
    .replace(/(\b(?:x-api-key|api-key)\s*:\s*)[^\s'"]+/gi, "$1[redacted]")
    .replace(/((?:^|\s)--[\w-]*(?:api[-_]?key|password|secret|token)[\w-]*\s+)(?:"[^"]*"|'[^']*'|[^\s;]+)/gi, "$1[redacted]")
    .replace(/\b([\w-]*(?:api[_-]?key|password|secret|token)[\w-]*\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s;]+)/gi, "$1[redacted]");
}

export function monitorProgress(progress: CodexProgress, includeOutput: boolean): CodexProgress {
  const message = !includeOutput && progress.kind === "message" ? "Codex posted an update."
    : !includeOutput && progress.kind === "error" ? "Codex reported an error. See the MCP job for details."
    : redact(progress.message);
  return { ...progress, message };
}

export function monitorEvidence(result: CodexExecResult, includeOutput: boolean): RunEvidence {
  return {
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    commands: result.commands.slice(-50).map((command) => ({
      ...command, command: redact(command.command).slice(0, 2_000),
    })),
    changedFiles: result.changedFiles?.slice(0, 100) ?? null,
    gitSummary: result.gitSummary.slice(0, 16_000),
    ...(includeOutput && { output: { stdout: redact(result.stdout).slice(-16_000), stderr: redact(result.stderr).slice(-16_000) } }),
  };
}
