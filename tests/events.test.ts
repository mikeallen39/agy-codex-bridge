import { describe, expect, it } from "vitest";
import { CodexEventReader } from "../src/codex/events.js";

describe("Codex event evidence", () => {
  it("records completed shell commands and a session ID from the CLI event stream", () => {
    const reader = new CodexEventReader();
    const command = { type: "command_execution", command: "npm test" };
    const events = [
      { type: "thread.started", thread_id: "session-with-a-saved-turn" },
      { type: "item.started", item: { ...command, status: "in_progress" } },
      { type: "item.completed", item: { ...command, status: "failed", exit_code: 1 } },
      { type: "item.completed", item: { ...command, status: "completed", exit_code: 0 } },
      { type: "item.completed", item: { type: "agent_message", text: "The test now passes." } },
    ];
    for (const event of events) expect(reader.read(JSON.stringify(event))).toBe(true);

    expect(reader.sessionId).toBe("session-with-a-saved-turn");
    expect(reader.commands).toEqual([
      { command: "npm test", status: "failed", exit_code: 1 },
      { command: "npm test", status: "completed", exit_code: 0 },
    ]);
    expect(reader.finalMessage).toBe("The test now passes.");
  });

  it("retains CLI errors and leaves plain output to the runner", () => {
    const reader = new CodexEventReader();
    expect(reader.read("an ordinary diagnostic")).toBe(false);
    expect(reader.read('{"type":"turn.failed","error":{"message":"Could not resume"}}')).toBe(true);
    expect(reader.lastError).toBe("Could not resume");
  });
});
