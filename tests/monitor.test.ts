import { appendFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { RunIndex } from "../src/monitor/index.js";
import { monitorEvidence, monitorProgress } from "../src/monitor/journal.js";

it("follows separate run files, retains a split event and replays evidence on refresh", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agy-monitor-"));
  const first = "codex_000000000001";
  const second = "codex_000000000002";
  const at = "2026-12-07T02:10:20Z";
  const record = (event: object) => Buffer.from(JSON.stringify({ ...event, at }) + "\n");
  const write = (id: string, data: Buffer) => appendFile(path.join(directory, `${id}.jsonl`), data);

  try {
    const job = { type: "started", cwd: "test", project: "test", backend: "exec", operation: "Task", turn: 1, writerPid: process.pid };
    await Promise.all([write(first, record(job)), write(second, record({ ...job, backend: "app-server" }))]);
    const index = new RunIndex(directory);
    expect((await index.refresh()).runs).toHaveLength(2);

    const activity = record({ type: "progress", progress: { at, kind: "files", message: "验证.txt" } });
    const split = activity.indexOf(Buffer.from("验")) + 1;
    await write(first, activity.subarray(0, split));
    expect((await index.refresh()).runs).toEqual([]);
    await write(first, activity.subarray(split));
    const changed = (await index.refresh()).runs;
    expect(changed).toHaveLength(1);
    expect(changed[0].timeline.at(-1)?.message).toBe("验证.txt");

    const evidence = { exitCode: 0, durationMs: 1000, commands: [], changedFiles: ["验证.txt"], gitSummary: " M 验证.txt" };
    await write(first, record({ type: "finished", status: "completed", evidence }));
    const reloaded = new RunIndex(directory);
    await reloaded.refresh();
    expect(reloaded.snapshot().find((run) => run.id === first)).toMatchObject({ status: "completed", evidence });
    expect(reloaded.snapshot().find((run) => run.id === second)).toMatchObject({ status: "running", backend: "app-server" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps default monitor messages and evidence free of raw output", () => {
  const at = "2026-12-07T02:10:20Z";
  expect(monitorProgress({ at, kind: "message", message: "private output" }, false).message).toBe("Codex posted an update.");
  expect(monitorProgress({ at, kind: "command", message: "tool --token sample-value" }, false).message).toBe("tool --token [redacted]");
  const result = monitorEvidence({
    exitCode: 0, timedOut: false, stdout: "private standard output", stderr: "private diagnostics",
    durationMs: 1000, gitSummary: "M file.ts", command: ["codex", "private prompt"], sessionId: null,
    commands: [{ command: "API_KEY=example node verify.cjs", status: "completed", exit_code: 0 }],
    changedFiles: ["file.ts"],
  }, false);
  expect(result.commands[0].command).toBe("API_KEY=[redacted] node verify.cjs");
  expect(JSON.stringify(result)).not.toContain("private");
  expect(result.output).toBeUndefined();
});
