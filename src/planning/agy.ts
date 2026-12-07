import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveAgyBinary } from "../cli/planner.js";
import { appendBounded, stopProcessTree } from "../codex/process.js";
import { artifact, outputSchema, type PlanningTurn } from "./workflow.js";

export const planningAgent = "agy-bridge-readonly-plan";
export const planningAgentDefinition = `---
name: ${planningAgent}
description: Produce and review read-only plans from supplied context.
mainAgent: true
subagent: false
commandExecutionPolicy: "off"
inheritMcp: false
inheritCustomizations: false
tools:
  - read_file
---

You are a read-only planning participant. Use the current turn's task and evidence to produce a structured planning response. If this turn names a file for its materials, read that new file with read_file. Do not execute commands, modify files, or delegate work.
`;
const settings = {
  permissions: {
    deny: ["command(*)", "unsandboxed(*)", "write_file(*)", "mcp(*)", "read_url(*)", "execute_url(*)", "download_url(*)"],
  },
};

interface AgyResult {
  status: string;
  response?: string;
  structured_output?: unknown;
  conversation_id?: string;
  error?: string;
}

export class AgyPlanningSession {
  private readonly bin = resolveAgyBinary();
  private sessionId?: string;
  private turnNumber = 0;
  private activeTurn?: Promise<PlanningTurn>;

  constructor(
    private readonly cwd: string,
    private readonly timeoutMs: number,
    private readonly signal: AbortSignal,
    private readonly model?: string
  ) {}

  turn(prompt: string): Promise<PlanningTurn> {
    return this.activeTurn = this.runTurn(prompt);
  }

  private async runTurn(prompt: string): Promise<PlanningTurn> {
    this.signal.throwIfAborted();
    this.turnNumber++;
    let material = prompt;
    // Keep one-shot invocations below the Windows command-line length limit.
    if (Buffer.byteLength(prompt, "utf8") > 12 * 1024) {
      const file = path.join(this.cwd, `turn-${this.turnNumber}.txt`);
      await writeFile(file, prompt);
      material = `Read the new file for turn ${this.turnNumber} in full with read_file: ${file}. Continue reading if output is truncated.`;
    }
    this.signal.throwIfAborted();
    const started = Date.now();
    const instructions = [
      material,
      "Use only the supplied planning context and this conversation. Perform planning only.",
      `Return only one JSON object matching this JSON Schema: ${JSON.stringify(outputSchema)}`,
    ].join("\n");
    const args = [
      "--agent", planningAgent, "--settings", JSON.stringify(settings),
      "--output-format", "json", "--print-timeout", `${this.timeoutMs / 1000}s`,
      "--log-file", path.join(this.cwd, "agy.log"), "--print", instructions,
    ];
    if (this.sessionId) args.push("--conversation", this.sessionId);
    if (this.model) args.push("--model", this.model);
    const result = await this.readResult(args);
    if (result.status !== "SUCCESS" || !result.conversation_id) {
      throw new Error(`AGY planning turn failed: ${result.error ?? result.status}`);
    }
    if (this.sessionId && this.sessionId !== result.conversation_id) {
      throw new Error("AGY changed conversation during the planning run.");
    }
    this.sessionId = result.conversation_id;
    const body = result.response?.trim() ?? "";
    const json = /^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i.exec(body)?.[1] ?? body;
    return {
      result: artifact.parse(result.structured_output ?? JSON.parse(json)),
      sessionId: this.sessionId,
      durationMs: Date.now() - started,
    };
  }

  private async readResult(args: string[]): Promise<AgyResult> {
    const child = spawn(this.bin, args, {
      cwd: this.cwd, stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32", windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const stop = () => stopProcessTree(child);
    const deadline = setTimeout(() => {
      timedOut = true;
      stop();
    }, this.timeoutMs + 3_000);
    this.signal.addEventListener("abort", stop, { once: true });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout = appendBounded(stdout, chunk); });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2_000); });
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
      this.signal.throwIfAborted();
      if (timedOut) throw new Error(`AGY planning turn timed out after ${this.timeoutMs / 1000}s.`);
      if (code !== 0) throw new Error(`AGY planning turn failed (exit ${code}): ${stdout.trim() || stderr.trim()}`);
      return JSON.parse(stdout) as AgyResult;
    } finally {
      clearTimeout(deadline);
      this.signal.removeEventListener("abort", stop);
    }
  }

  async close(): Promise<void> {
    await this.activeTurn;
  }
}
