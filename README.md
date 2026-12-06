# agy-codex-bridge

An open-source **MCP (Model Context Protocol) orchestration bridge** that lets **Google Antigravity** act as the high-level **Planner & Reviewer** while delegating concrete coding, refactoring, and testing subtasks to **OpenAI Codex CLI**.

## Install as an Antigravity plugin

Install Node.js 20 or newer, the Antigravity CLI (`agy`), and Codex CLI. Sign in with `codex login`. From the repository root, build and link the local MCP executable, validate the plugin, and install it.

```bash
npm install && npm run build && npm link
agy plugin validate --strict .
agy plugin install .
```

Open Antigravity and use `/codex-delegate`, or choose a starter prompt on the plugin details page.

After publishing the package to npm, change the `codex` server's `command` to `"npx"` and its `args` to `["-y", "agy-codex-bridge", "serve"]` in the root `mcp_config.json`. Push that configuration to GitHub to let Antigravity fetch the bridge from npm when it starts the server.

```bash
agy plugin install https://github.com/mikeallen39/agy-codex-bridge
```

## Why this exists

`agy-codex-bridge` connects Antigravity's planning and review workflow to local `codex exec` and `codex review` runs.

- **Structured Task Handoff**: Passes task goal, target files, and acceptance criteria cleanly to Codex.
- **Verification Evidence**: Reports exit codes for observed commands, Git-visible changes during each run, and a summary of the working tree.
- **Sync & Async Execution**: Run quick subtasks synchronously (`run_codex_task`) or large refactors asynchronously (`start_codex_task` + `get_codex_task_status`).
- **Session Resume & Review**: Supports `codex exec resume` (`resume_codex_task`) and `codex review` (`review_changes_with_codex`).
- **Safety Guardrails**: Optional `CODEX_BRIDGE_ALLOWED_ROOTS` boundary enforcement with symlink resolution, plus zero credential handling (reuses your local `codex login` session).
- **One-Command Setup & Diagnostics**: Built-in `init` and `doctor` CLI commands.

## Prerequisites

- **Node.js** `>= 20`
- **OpenAI Codex CLI** installed and authenticated (`codex --version` works locally)
- **Google Antigravity** (IDE, 2.0, or CLI)

## Quick Start (Local Development)

```bash
npm install
npm run typecheck
npm test
npm run build
```

Link locally or publish to npm, then run inside any target project:

```bash
npx agy-codex-bridge init
npx agy-codex-bridge doctor
```

This generates:
1. `.agents/mcp_config.json` — registers `codex-bridge` in Antigravity with `CODEX_BRIDGE_ALLOWED_ROOTS` scoped to your workspace.
2. `.agents/rules/codex-workflow.md` — recommended Planner/Executor collaboration rules for Antigravity.

## Manual Antigravity Configuration

Add to your project's `.agents/mcp_config.json` or global `~/.gemini/config/mcp_config.json`:

```json
{
  "mcpServers": {
    "codex-bridge": {
      "command": "npx",
      "args": ["-y", "agy-codex-bridge", "serve"],
      "env": {
        "CODEX_BRIDGE_ALLOWED_ROOTS": "/absolute/path/to/your/workspace"
      }
    }
  }
}
```

## Exposed MCP Tools

| Tool | Purpose |
| :--- | :--- |
| `run_codex_task` | Synchronously execute a scoped coding task via `codex exec` and return stdout, stderr tail, exit code, and git diff summary. |
| `start_codex_task` | Launch a long-running Codex task in the background and return a `job_id`. |
| `get_codex_task_status` | Poll status and collect final output/diff of an async job. |
| `resume_codex_task` | Continue a previous non-ephemeral Codex session via `codex exec resume`. |
| `review_changes_with_codex` | Run `codex review` against uncommitted changes, a base branch, or a commit SHA. |

## Verify and continue a task

Set `ephemeral` to `false` when you expect follow-up edits. Pass the returned `session_id` with the same workspace path to `resume_codex_task` when you ask Codex to address a review finding.

Execution results include both readable output and structured MCP data. Use `commands` to check which shell commands Codex reported for a delegated or resumed task and their exit codes. Use `changed_files` to identify Git-visible working-tree and index changes under the requested directory between the start and end of a run. Paths are relative to the repository root. An empty array means the comparison found no changes. A `null` value means the bridge could not compare the Git state. Inspect the actual diff before accepting the work. Concurrent edits in the same directory can appear in `changed_files`.

## Environment Variables

- `CODEX_BIN`: Override the path to the `codex` executable (default: `codex`).
- `CODEX_BRIDGE_ALLOWED_ROOTS`: List of allowed root directories. Separate paths with commas, semicolons on Windows, or colons on macOS and Linux. When set, the bridge rejects any `cwd` outside these roots.

## Security Notes

- This bridge never reads, stores, or transmits your OpenAI API keys; authentication is delegated entirely to your local Codex CLI.
- Keep `run_codex_task` / `start_codex_task` on Antigravity's default **Ask** confirmation policy when working on sensitive repositories.

## License

MIT
