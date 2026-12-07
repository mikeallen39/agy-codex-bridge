import type { CodexCommandEvidence, CodexProgress } from "./types.js";

interface CodexEvent {
  type?: unknown;
  thread_id?: unknown;
  message?: unknown;
  error?: { message?: unknown } | null;
  item?: {
    type?: unknown;
    text?: unknown;
    command?: unknown;
    exit_code?: unknown;
    status?: unknown;
    changes?: { path?: string }[];
  } | null;
}

export class CodexEventReader {
  sessionId: string | null = null;
  finalMessage = "";
  lastError = "";
  readonly commands: CodexCommandEvidence[] = [];

  constructor(
    private readonly onProgress?: (progress: CodexProgress) => void,
    private readonly onSession?: (sessionId: string) => void
  ) {}

  progress(kind: CodexProgress["kind"], message: string): void {
    this.onProgress?.({ at: new Date().toISOString(), kind, message: message.slice(0, 2_000) });
  }

  // Return false for plain stdout so custom launchers and early errors stay visible.
  read(line: string): boolean {
    let event: CodexEvent;
    try {
      event = JSON.parse(line) as CodexEvent;
    } catch {
      return false;
    }
    if (typeof event?.type !== "string") return false;

    if (event.type === "thread.started" && typeof event.thread_id === "string") {
      this.sessionId = event.thread_id;
      this.onSession?.(event.thread_id);
      this.progress("turn", "Codex session started");
    }
    if (event.type === "error" && typeof event.message === "string") {
      this.lastError = event.message;
      this.progress("error", event.message);
    }
    if (event.type === "turn.failed" && typeof event.error?.message === "string") {
      this.lastError = event.error.message;
      this.progress("error", event.error.message);
    }
    if (event.type === "item.started" && event.item?.type === "command_execution" && typeof event.item.command === "string") {
      this.progress("command", `Started: ${event.item.command}`);
    }
    if (event.type !== "item.completed") return true;

    const item = event.item;
    if (item?.type === "agent_message" && typeof item.text === "string") {
      this.finalMessage = item.text;
      this.progress("message", item.text);
    }
    if (item?.type === "file_change" && Array.isArray(item.changes)) {
      this.progress("files", item.changes.slice(0, 12).map((change) => change?.path).filter(Boolean).join(", "));
    }
    if (
      item?.type === "command_execution" && typeof item.command === "string" &&
      (item.status === "completed" || item.status === "failed" || item.status === "declined")
    ) {
      this.commands.push({
        command: item.command,
        exit_code: typeof item.exit_code === "number" ? item.exit_code : null,
        status: item.status,
      });
      this.progress("command", `${item.status} (exit ${item.exit_code ?? "unknown"}): ${item.command}`);
    }
    return true;
  }
}
