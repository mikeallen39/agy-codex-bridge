import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { captureWorkingTree, collectGitSummary, compareWorkingTrees } from "../git/diff.js";
import { BRIDGE_VERSION } from "../version.js";
import { CodexEventReader } from "./events.js";
import { resolveCodexExecutable } from "./executable.js";
import { appendBounded, stopProcessTree } from "./process.js";
import type { CodexDecision, CodexDecisionAnswer, CodexExecResult, CodexProgress, CodexTaskRequest } from "./types.js";

type RpcId = number | string;
interface RpcTurn { id: string; status?: string; error?: { message?: string } | null }
interface RpcMessage {
  id?: RpcId;
  method?: string;
  error?: { message?: string };
  result?: { thread?: { id: string }; turn?: RpcTurn };
  params?: {
    threadId?: string;
    turnId?: string;
    turn?: RpcTurn;
    requestId?: RpcId;
    item?: {
      type?: string;
      text?: string;
      command?: string;
      exitCode?: number;
      status?: string;
      changes?: { path?: string }[];
    };
    reason?: string;
    command?: string;
    cwd?: string;
    availableDecisions?: unknown[];
    questions?: { id: string; header: string; question: string; options?: unknown[] }[];
  };
}

export interface AppServerControls {
  steer(instruction: string): Promise<void>;
  respond(id: string, answer: CodexDecisionAnswer): void;
}

interface TurnOptions {
  request: CodexTaskRequest;
  prompt: string;
  sessionId?: string;
  signal: AbortSignal;
  onProgress(progress: CodexProgress): void;
  onSession(sessionId: string): void;
  onSpawn(pid: number): void;
  onDecisions(decisions: CodexDecision[]): void;
  onControls(controls: AppServerControls): void;
}

export async function runAppServerTurn(options: TurnOptions): Promise<CodexExecResult> {
  const { request, signal } = options;
  const before = await captureWorkingTree(request.cwd);
  signal.throwIfAborted();
  const started = Date.now();
  const command = [resolveCodexExecutable(), "app-server"];
  const child = spawn(command[0], command.slice(1), {
    cwd: request.cwd,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  if (child.pid) options.onSpawn(child.pid);
  const events = new CodexEventReader(options.onProgress);
  const pending = new Map<RpcId, (message: RpcMessage) => void>();
  const decisions = new Map<string, { request: RpcMessage; decision: CodexDecision }>();
  let nextId = 0;
  let threadId = "";
  let turnId = "";
  let end: RpcTurn | undefined;
  let error: Error | undefined;
  let stderr = "";
  let timedOut = false;
  let shutdownTimer: NodeJS.Timeout | undefined;

  function send(message: object): void {
    if (!child.stdin.writable) throw new Error("Codex App Server is no longer accepting input.");
    child.stdin.write(JSON.stringify(message) + "\n");
  }

  function rpc(method: string, params: object): Promise<RpcMessage["result"]> {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, (message) => {
        if (message.error) reject(new Error(`${method}: ${message.error.message ?? "request failed"}`));
        else resolve(message.result);
      });
      try {
        send({ id, method, params });
      } catch (err) {
        pending.delete(id);
        reject(err);
      }
    });
  }

  function reportDecisions(): void {
    options.onDecisions([...decisions.values()].map(({ decision }) => decision));
  }

  function handleRequest(message: RpcMessage & { id: RpcId }): void {
    const { id, method, params } = message;
    const kind = method === "item/commandExecution/requestApproval" ? "command"
      : method === "item/fileChange/requestApproval" ? "files"
      : method === "item/tool/requestUserInput" || method === "tool/requestUserInput" ? "input" : undefined;
    if (!kind || params?.threadId !== threadId || signal.aborted) {
      send({ id, error: { code: -32601, message: "This request is unavailable in the bridge." } });
      return;
    }
    const decision: CodexDecision = {
      id: `${typeof id}:${id}`,
      kind,
      detail: kind === "input" ? params.questions
        : { command: params.command, cwd: params.cwd, reason: params.reason, available_decisions: params.availableDecisions },
    };
    decisions.set(decision.id, { request: message, decision });
    reportDecisions();
  }

  options.onControls({
    async steer(instruction) {
      if (!turnId || end || signal.aborted) throw new Error("There is no steerable Codex turn yet.");
      await rpc("turn/steer", { threadId, expectedTurnId: turnId, input: [{ type: "text", text: instruction }] });
    },
    respond(id, answer) {
      const entry = decisions.get(id);
      if (!entry || end || signal.aborted) throw new Error("That decision is no longer pending.");
      const { request: message, decision } = entry;
      let result: object;
      if (decision.kind === "input") {
        const expected = message.params?.questions?.map(({ id }) => id) ?? [];
        const answers = answer.answers;
        if (!answers || !expected.length || expected.some((key) => !answers[key]?.length)
            || Object.keys(answers).some((key) => !expected.includes(key))) {
          throw new Error("Supply an answer for each pending question ID.");
        }
        result = { answers: Object.fromEntries(expected.map((key) => [key, { answers: answers[key] }])) };
      } else {
        const available = message.params?.availableDecisions;
        if (!answer.decision || (available && !available.includes(answer.decision))) {
          throw new Error("Choose an available one-time approval decision.");
        }
        result = { decision: answer.decision };
      }
      send({ id: message.id, result });
      decisions.delete(id);
      reportDecisions();
    },
  });

  function readMessage(line: string): void {
    const message = JSON.parse(line) as RpcMessage;
    const { id, method, params } = message;
    if (id !== undefined) {
      if (method) handleRequest({ ...message, id });
      else {
        const resolve = pending.get(id);
        pending.delete(id);
        resolve?.(message);
      }
      return;
    }
    if (!threadId || params?.threadId !== threadId) return;
    if (method === "serverRequest/resolved" && params.requestId !== undefined) {
      decisions.delete(`${typeof params.requestId}:${params.requestId}`);
      reportDecisions();
    }
    if (method === "turn/started" && params.turn) {
      turnId = params.turn.id;
      events.progress("turn", "Codex turn started");
    }
    if (method === "turn/completed" && params.turn && (!turnId || params.turn.id === turnId)) {
      end = params.turn;
      closeInput();
      return;
    }
    if (params.turnId && turnId && params.turnId !== turnId) return;
    const item = params.item;
    if (!item || (method !== "item/started" && method !== "item/completed")) return;
    const type = { commandExecution: "command_execution", fileChange: "file_change", agentMessage: "agent_message" }[
      item.type as "commandExecution" | "fileChange" | "agentMessage"
    ];
    if (type) {
      events.read(JSON.stringify({
        type: method.replace("/", "."),
        item: { ...item, type, exit_code: item.exitCode },
      }));
    }
  }

  function closeInput(): void {
    child.stdin.end();
    shutdownTimer ??= setTimeout(() => stopProcessTree(child), 3_000).unref();
  }

  function stop(): void {
    if (!turnId) {
      stopProcessTree(child);
      return;
    }
    shutdownTimer ??= setTimeout(() => stopProcessTree(child), 5_000).unref();
    void rpc("turn/interrupt", { threadId, turnId }).catch(() => stopProcessTree(child));
  }

  const settled = new Promise<void>((resolve) => child.once("close", () => {
    for (const reply of pending.values()) reply({ error: { message: "Codex App Server closed." } });
    pending.clear();
    resolve();
  }));
  child.on("error", (err) => { error = err; });
  child.stdin.on("error", (err) => { error ??= err; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = appendBounded(stderr, chunk); });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", (line) => {
    try {
      readMessage(line);
    } catch (err) {
      error ??= new Error("Invalid response from Codex App Server.", { cause: err });
      stopProcessTree(child);
    }
  });
  const timer = setTimeout(() => { timedOut = true; stop(); }, (request.timeoutSec ?? 600) * 1000);
  signal.addEventListener("abort", stop, { once: true });

  try {
    await rpc("initialize", { clientInfo: { name: "agy-codex-bridge", version: BRIDGE_VERSION }, capabilities: { experimentalApi: true } });
    send({ method: "initialized", params: {} });
    const cwd = request.cwd;
    const approvalPolicy = "on-request";
    const sandbox = request.sandbox ?? "workspace-write";
    const thread = options.sessionId
      ? await rpc("thread/resume", { threadId: options.sessionId, cwd, sandbox, approvalPolicy, excludeTurns: true })
      : await rpc("thread/start", { cwd, sandbox, approvalPolicy, ephemeral: request.ephemeral ?? true });
    if (!thread?.thread?.id) throw new Error("Codex App Server returned no thread ID.");
    threadId = thread.thread.id;
    if (!request.ephemeral) options.onSession(threadId);
    signal.throwIfAborted();
    if (!timedOut) {
      const sandboxPolicy = sandbox === "read-only"
        ? { type: "readOnly", networkAccess: false }
        : { type: "workspaceWrite", writableRoots: [cwd], networkAccess: false };
      const turn = await rpc("turn/start", {
        threadId, cwd, approvalPolicy, sandboxPolicy, effort: request.reasoningEffort ?? "medium",
        input: [{ type: "text", text: options.prompt }],
      });
      turnId = turn?.turn?.id ?? turnId;
      if (!turnId) throw new Error("Codex App Server returned no turn ID.");
      if (signal.aborted || timedOut) stop();
    }
    await settled;
  } catch (err) {
    error ??= err instanceof Error ? err : new Error(String(err));
    closeInput();
    await settled;
  } finally {
    clearTimeout(timer);
    clearTimeout(shutdownTimer);
    signal.removeEventListener("abort", stop);
    options.onDecisions([]);
  }

  const [gitSummary, after] = await Promise.all([collectGitSummary(request.cwd), captureWorkingTree(request.cwd)]);
  if (!end && !signal.aborted && !timedOut) {
    stderr = appendBounded(stderr, `\n${error?.message ?? "Codex App Server exited before finishing its turn."}`);
  }
  return {
    exitCode: end?.status === "completed" ? 0 : 1,
    timedOut,
    stdout: events.finalMessage,
    stderr: appendBounded(stderr, end?.error?.message ?? ""),
    durationMs: Date.now() - started,
    gitSummary,
    command,
    sessionId: request.ephemeral ? null : threadId || options.sessionId || null,
    commands: events.commands,
    changedFiles: compareWorkingTrees(before, after),
  };
}
