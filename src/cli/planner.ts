import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const plannerAgent = "agy-codex-bridge-planner";
const plannerSettings = fileURLToPath(new URL("../../profiles/planner-settings.json", import.meta.url));

export function resolveAgyBinary(): string {
  if (process.env.AGY_BIN) return process.env.AGY_BIN;
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const installedAgy = path.join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe");
    if (existsSync(installedAgy)) return installedAgy;
  }
  return "agy";
}

export async function runPlanner(args: string[]): Promise<number> {
  if (args.length && (args.length !== 2 || args[0] !== "--prompt" || !args[1].trim())) {
    throw new Error("Usage: agy-codex-bridge planner [--prompt <text>]");
  }

  const workspace = realpathSync(process.cwd());
  const rootSeparators = process.platform === "win32" ? /[,;]/ : /[,:;]/;
  if (rootSeparators.test(workspace)) {
    throw new Error("The project path contains a separator used by CODEX_BRIDGE_ALLOWED_ROOTS.");
  }
  accessSync(plannerSettings, constants.R_OK);

  const launchArgs = ["--agent", plannerAgent, "--settings", plannerSettings];
  if (args.length) launchArgs.push("--prompt", args[1]);
  const agy = resolveAgyBinary();

  // The interactive AGY session receives terminal interrupts in the same process group.
  const keepLauncherOpen = () => {};
  process.on("SIGINT", keepLauncherOpen);
  try {
    return await new Promise<number>((resolve, reject) => {
      const child = spawn(agy, launchArgs, {
        cwd: workspace,
        env: { ...process.env, CODEX_BRIDGE_ALLOWED_ROOTS: workspace },
        stdio: "inherit",
      });
      child.once("error", (error) => {
        reject(new Error(`Could not launch Antigravity CLI (${agy}): ${error.message}`));
      });
      child.once("close", (code, signal) => resolve(code ?? (signal === "SIGINT" ? 130 : 1)));
    });
  } finally {
    process.off("SIGINT", keepLauncherOpen);
  }
}
