import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.resolve(__dirname, "../../templates");

export interface InitOptions {
  targetDir?: string;
  force?: boolean;
}

export function runInit(options: InitOptions = {}): void {
  const rootDir = path.resolve(options.targetDir ?? process.cwd());
  const agentsDir = path.join(rootDir, ".agents");
  const rulesDir = path.join(agentsDir, "rules");
  const mcpConfigPath = path.join(agentsDir, "mcp_config.json");
  const ruleTargetPath = path.join(rulesDir, "codex-workflow.md");

  fs.mkdirSync(rulesDir, { recursive: true });

  // 1. Merge or create .agents/mcp_config.json
  let config: { mcpServers?: Record<string, unknown> } = {};
  if (fs.existsSync(mcpConfigPath)) {
    try {
      config = JSON.parse(fs.readFileSync(mcpConfigPath, "utf8")) as {
        mcpServers?: Record<string, unknown>;
      };
    } catch {
      console.error(`Warning: Could not parse existing ${mcpConfigPath}, backing it up.`);
      fs.copyFileSync(mcpConfigPath, `${mcpConfigPath}.bak`);
      config = {};
    }
  }

  config.mcpServers = config.mcpServers ?? {};
  if (!config.mcpServers["codex-bridge"] || options.force) {
    config.mcpServers["codex-bridge"] = {
      command: "npx",
      args: ["-y", "agy-codex-bridge", "serve"],
      env: {
        CODEX_BRIDGE_ALLOWED_ROOTS: rootDir,
      },
    };
    fs.writeFileSync(mcpConfigPath, JSON.stringify(config, null, 2) + "\n", "utf8");
    console.log(`Updated: ${mcpConfigPath}`);
  } else {
    console.log(`Skipped (already configured): ${mcpConfigPath} (use --force to overwrite)`);
  }

  // 2. Copy Antigravity collaboration rule template
  const ruleTemplatePath = path.join(TEMPLATES_DIR, "antigravity-rule.md");
  if (!fs.existsSync(ruleTargetPath) || options.force) {
    const content = fs.existsSync(ruleTemplatePath)
      ? fs.readFileSync(ruleTemplatePath, "utf8")
      : "# Antigravity x Codex Collaboration Rule\n";
    fs.writeFileSync(ruleTargetPath, content, "utf8");
    console.log(`Created: ${ruleTargetPath}`);
  } else {
    console.log(`Skipped (already exists): ${ruleTargetPath} (use --force to overwrite)`);
  }

  console.log("\nNext steps:");
  console.log("  1. Run `agy-codex-bridge doctor` to verify your local Codex CLI.");
  console.log("  2. Refresh Installed MCP Servers in Google Antigravity.");
}
