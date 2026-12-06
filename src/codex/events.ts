import type { CodexCommandEvidence } from "./types.js";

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
  } | null;
}

export class CodexEventReader {
  sessionId: string | null = null;
  finalMessage = "";
  lastError = "";
  readonly commands: CodexCommandEvidence[] = [];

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
    }
    if (event.type === "error" && typeof event.message === "string") {
      this.lastError = event.message;
    }
    if (event.type === "turn.failed" && typeof event.error?.message === "string") {
      this.lastError = event.error.message;
    }
    if (event.type !== "item.completed") return true;

    const item = event.item;
    if (item?.type === "agent_message" && typeof item.text === "string") {
      this.finalMessage = item.text;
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
    }
    return true;
  }
}
