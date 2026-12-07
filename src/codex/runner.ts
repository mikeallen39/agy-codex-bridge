import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { captureWorkingTree, collectGitSummary, compareWorkingTrees } from "../git/diff.js";
import { CodexEventReader } from "./events.js";
import { resolveCodexExecutable } from "./executable.js";
import { appendBounded, stopProcessTree } from "./process.js";
import type { CodexExecResult, CodexProgress } from "./types.js";

const DEFAULT_TIMEOUT_SEC = 300;
interface RunOptions {
  input?: string;
  signal?: AbortSignal;
  onProgress?: (progress: CodexProgress) => void;
  onSession?: (sessionId: string) => void;
  onSpawn?: (pid: number) => void;
}

export async function runCodexCommand(
  args: string[],
  cwd: string,
  timeoutSec: number = DEFAULT_TIMEOUT_SEC,
  codexBin: string = resolveCodexExecutable(),
  options: RunOptions = {}
): Promise<CodexExecResult> {
  const before = await captureWorkingTree(cwd);
  options.signal?.throwIfAborted();
  const startedAt = Date.now();

  return new Promise<CodexExecResult>((resolve, reject) => {
    const spawnOptions = {
      cwd,
      env: process.env,
      detached: process.platform !== "win32",
    };
    const child = options.input === undefined
      ? spawn(codexBin, args, { ...spawnOptions, stdio: ["ignore", "pipe", "pipe"] })
      : spawn(codexBin, args, { ...spawnOptions, stdio: "pipe" });
    if (child.pid) options.onSpawn?.(child.pid);

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const stop = () => stopProcessTree(child);
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutSec * 1000);
    options.signal?.addEventListener("abort", stop, { once: true });
    const dispose = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
    };

    const events = args[0] === "exec" && args.includes("--json")
      ? new CodexEventReader(options.onProgress, args.includes("--ephemeral") ? undefined : options.onSession)
      : null;
    if (events) {
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      lines.on("line", (line) => {
        if (!events.read(line)) stdout = appendBounded(stdout, `${line}\n`);
      });
    } else {
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout = appendBounded(stdout, chunk);
      });
    }
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = appendBounded(stderr, chunk);
    });

    child.on("error", (err) => {
      dispose();
      reject(err);
    });
    if (child.stdin) {
      // Codex can reject arguments and exit before consuming the prompt.
      child.stdin.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code !== "EPIPE" && err.code !== "ERR_STREAM_DESTROYED") {
          stop();
          reject(err);
        }
      });
      child.stdin.end(options.input);
    }

    child.on("close", async (code) => {
      dispose();
      const durationMs = Date.now() - startedAt;
      const [gitSummary, after] = await Promise.all([
        collectGitSummary(cwd),
        captureWorkingTree(cwd),
      ]);
      resolve({
        exitCode: code,
        timedOut,
        stdout: appendBounded(stdout, events?.finalMessage ?? ""),
        stderr: events?.lastError ? appendBounded(stderr, `\n${events.lastError}`) : stderr,
        durationMs,
        gitSummary,
        command: [codexBin, ...args],
        sessionId: args[1] === "resume" || !args.includes("--ephemeral")
          ? events?.sessionId ?? null
          : null,
        commands: events?.commands ?? [],
        changedFiles: compareWorkingTrees(before, after),
      });
    });
  });
}
