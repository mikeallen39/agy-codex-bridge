#!/usr/bin/env node
import { runDoctor } from "./cli/doctor.js";
import { runInit } from "./cli/init.js";
import { runPlan } from "./cli/plan.js";
import { runPlanner } from "./cli/planner.js";
import { startMcpServer } from "./mcp/server.js";
import { runMonitor } from "./monitor/server.js";
import { BRIDGE_VERSION } from "./version.js";

function printHelp(): void {
  console.log(`agy-codex-bridge v${BRIDGE_VERSION}

Usage:
  agy-codex-bridge [command] [options]

Commands:
  serve            Start the MCP server over stdio (default)
  init [--force]   Initialize .agents/mcp_config.json and collaboration rules
  doctor           Verify local Node.js, Codex CLI, Git, and MCP config
  planner          Open the dedicated Antigravity planner in the current project
  plan             Draft and cross-review a read-only plan with AGY and Codex
  ui [--port N]    Start the read-only local Codex monitor
  help             Show this help message
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] ?? "serve";

  switch (command) {
    case "serve":
      await startMcpServer();
      break;
    case "init":
      runInit({ force: args.includes("--force") });
      break;
    case "doctor":
      process.exitCode = runDoctor();
      break;
    case "planner":
      process.exitCode = await runPlanner(args.slice(1));
      break;
    case "plan":
      await runPlan(args.slice(1));
      break;
    case "ui":
      await runMonitor(args.slice(1));
      break;
    case "help":
    case "--help":
    case "-h":
      printHelp();
      break;
    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("[agy-codex-bridge] Fatal error:", err);
  process.exit(1);
});
