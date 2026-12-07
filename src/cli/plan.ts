import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs, promisify } from "node:util";
import { resolveCodexExecutable } from "../codex/executable.js";
import { runCodexCommand } from "../codex/runner.js";
import { AgyPlanningSession, planningAgent, planningAgentDefinition } from "../planning/agy.js";
import { artifact, discussPlan, outputSchema, type Artifact, type PlanningTurn } from "../planning/workflow.js";

const execFileAsync = promisify(execFile);
const usage = "Usage: agy-codex-bridge plan [--context <utf8-file>]... [--agy-only] [--agy-model <model>] [--json] [--timeout <seconds>] <task>";
const contextLimit = 64 * 1024;

async function loadContext(files: string[]) {
  let totalBytes = 0;
  const inputs = [];
  for (const file of files) {
    const info = await stat(file);
    if (!info.isFile()) throw new Error(`Context must be a regular text file: ${file}`);
    if (info.size > contextLimit - totalBytes) throw new Error("Planning context exceeds 64 KiB. Provide focused excerpts.");
    const buffer = await readFile(file);
    totalBytes += buffer.length;
    if (totalBytes > contextLimit) throw new Error("Planning context exceeds 64 KiB. Provide focused excerpts.");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    if (text.includes("\0")) throw new Error(`Context must be UTF-8 text: ${file}`);
    inputs.push({ file, text, sha256: createHash("sha256").update(buffer).digest("hex") });
  }
  return inputs;
}

function markdown(plan: Artifact): string {
  const sections = ["# Plan", plan.summary, "## Steps"];
  for (const [index, step] of plan.steps.entries()) {
    sections.push(`${index + 1}. ${step.action}\n   - Verify: ${step.verify}${step.evidence.length ? "\n   - Evidence: " + step.evidence.join(", ") : ""}`);
  }
  if (plan.findings.length) {
    sections.push("## Review findings", ...plan.findings.map((finding) =>
      `- ${finding.issue}\n  - Recommendation: ${finding.recommendation}${finding.evidence.length ? "\n  - Evidence: " + finding.evidence.join(", ") : ""}`));
  }
  sections.push("## Open decisions", ...(plan.decisions.length
    ? plan.decisions.map((decision) => `- ${decision.question}\n  - Options: ${decision.options.join(" / ")}\n  - Impact: ${decision.impact}`)
    : ["None reported."]));
  return sections.join("\n\n");
}

export async function runPlan(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      context: { type: "string", multiple: true },
      "agy-only": { type: "boolean" },
      "agy-model": { type: "string" },
      json: { type: "boolean" },
      timeout: { type: "string", default: "180" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const timeout = Number(values.timeout);
  if (!Number.isInteger(timeout) || timeout < 10 || timeout > 600) {
    throw new Error("--timeout must be an integer from 10 to 600 seconds per turn.");
  }
  if (positionals.length !== 1 || !positionals[0].trim()) throw new Error(usage);
  const [task] = positionals;
  const inputs = await loadContext(values.context ?? []);
  const context = inputs.map(({ file, text }) => `--- BEGIN ${file} ---\n${text}\n--- END ${file} ---`).join("\n\n");
  const head = await execFileAsync("git", ["rev-parse", "--verify", "HEAD"], { timeout: 5_000 })
    .then(({ stdout }) => stdout.trim()).catch(() => null);
  const sharedContext = head ? `Planning caller's Git HEAD: ${head}\n${context}` : context;
  const codexBin = values["agy-only"] ? undefined : resolveCodexExecutable();
  const tempRoot = await realpath(tmpdir());
  const sandbox = await mkdtemp(path.join(tempRoot, "agy-codex-plan-"));
  const schemaPath = path.join(sandbox, "response.json");
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error("Planning interrupted."));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  let agy: AgyPlanningSession | undefined;
  let codexSession: string | undefined;
  let activeCodexTurn: Promise<PlanningTurn> | undefined;

  async function askCodex(prompt: string): Promise<PlanningTurn> {
    controller.signal.throwIfAborted();
    const flags = [
      "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "--json",
      "-c", 'sandbox_mode="read-only"', "-c", 'approval_policy="never"',
      "-c", 'model_reasoning_effort="low"', "--output-schema", schemaPath,
    ];
    const args = codexSession ? ["exec", "resume", ...flags, "--", codexSession, "-"] : ["exec", ...flags, "-"];
    let reportedFileChange = false;
    const result = await runCodexCommand(args, sandbox, timeout, codexBin, {
      input: prompt,
      signal: controller.signal,
      onProgress: ({ kind }) => { if (kind === "files") reportedFileChange = true; },
    });
    controller.signal.throwIfAborted();
    if (result.timedOut) throw new Error(`Codex planning turn timed out after ${timeout}s.`);
    if (result.exitCode !== 0 || !result.sessionId) {
      throw new Error(`Codex planning turn failed (exit ${result.exitCode}): ${result.stderr.trim().slice(-2_000)}`);
    }
    if (result.commands.length || reportedFileChange) {
      throw new Error("Codex used execution tools during a planning turn. The plan was not accepted.");
    }
    if (codexSession && codexSession !== result.sessionId) throw new Error("Codex changed session during the planning run.");
    codexSession = result.sessionId;
    return { result: artifact.parse(JSON.parse(result.stdout)), sessionId: codexSession, durationMs: result.durationMs };
  }

  try {
    const agents = path.join(sandbox, ".agents", "agents");
    await mkdir(agents, { recursive: true });
    await Promise.all([
      writeFile(path.join(agents, `${planningAgent}.md`), planningAgentDefinition),
      writeFile(schemaPath, JSON.stringify(outputSchema)),
    ]);
    agy = new AgyPlanningSession(sandbox, timeout * 1000, controller.signal, values["agy-model"]);
    const agySession = agy;
    const started = Date.now();
    const result = await discussPlan(task, sharedContext, (prompt) => agySession.turn(prompt),
      codexBin ? (prompt) => (activeCodexTurn = askCodex(prompt)) : undefined,
      (phase) => console.error(`[plan] ${phase}`));
    const report = {
      mode: codexBin ? "dual" : "agy-only",
      agyModel: values["agy-model"] ?? null,
      task,
      callerGitHead: head,
      context: inputs.map(({ file, sha256 }) => ({ file, sha256 })),
      elapsedMs: Date.now() - started,
      ...result,
    };
    console.log(values.json ? JSON.stringify(report, null, 2) : markdown(report.final.result));
  } catch (error) {
    controller.abort();
    throw error;
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
    await Promise.allSettled([agy?.close(), activeCodexTurn]);
    if (path.dirname(await realpath(sandbox)) !== tempRoot) throw new Error("Unexpected planning temporary directory.");
    await rm(sandbox, { recursive: true, force: true });
  }
}
