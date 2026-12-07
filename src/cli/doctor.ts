import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolveCodexExecutable } from "../codex/executable.js";

interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

function tryCommand(cmd: string, args: string[]): { ok: boolean; output: string } {
  try {
    const out = execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
    });
    return { ok: true, output: out.trim() };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, output: msg.split("\n")[0] ?? msg };
  }
}

export function runDoctor(targetDir: string = process.cwd()): number {
  const checks: CheckResult[] = [];

  // 1. Node version
  const major = Number(process.versions.node.split(".")[0]);
  checks.push({
    name: "Node.js (>= 20)",
    ok: major >= 20,
    detail: `v${process.versions.node}`,
  });

  // 2. Codex CLI availability
  const codexBin = resolveCodexExecutable();
  const codexRes = tryCommand(codexBin, ["--version"]);
  checks.push({
    name: `Codex CLI (${codexBin})`,
    ok: codexRes.ok,
    detail: codexRes.ok
      ? codexRes.output
      : `Not found or failed: ${codexRes.output}`,
  });

  // 3. Git availability
  const gitRes = tryCommand("git", ["--version"]);
  checks.push({
    name: "Git CLI",
    ok: gitRes.ok,
    detail: gitRes.ok ? gitRes.output : "Not installed (git diff summaries disabled)",
  });

  // 4. Antigravity workspace MCP config
  const workspaceMcp = path.join(path.resolve(targetDir), ".agents", "mcp_config.json");
  const hasWorkspaceConfig = fs.existsSync(workspaceMcp);
  checks.push({
    name: "Workspace .agents/mcp_config.json",
    ok: hasWorkspaceConfig,
    detail: hasWorkspaceConfig
      ? `Found at ${workspaceMcp}`
      : "Not found (run `agy-codex-bridge init` to generate)",
  });

  console.log("agy-codex-bridge doctor\n");
  for (const check of checks) {
    const icon = check.ok ? "[OK]" : "[WARN]";
    console.log(`${icon} ${check.name}: ${check.detail}`);
  }

  const criticalFailed = !checks[0].ok || !checks[1].ok;
  return criticalFailed ? 1 : 0;
}
