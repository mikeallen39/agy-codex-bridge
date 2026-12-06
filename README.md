# agy-codex-bridge

An open-source **MCP (Model Context Protocol) orchestration bridge** that lets **Google Antigravity** act as the high-level **Planner & Reviewer** while delegating concrete coding, refactoring, and testing subtasks to **OpenAI Codex CLI**.

## Why this exists

Codex CLI already provides a built-in `codex mcp-server`, which is great for basic connectivity. `agy-codex-bridge` adds a structured **Planner -> Executor -> Verifier** workflow on top of `codex exec` and `codex review`:

- **Structured Task Handoff**: Passes task goal, target files, and acceptance criteria cleanly to Codex.
- **Automatic Verification Context**: Automatically attaches `git status --short` and `git diff --stat` to every execution result so Antigravity can inspect changes immediately.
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

## Environment Variables

- `CODEX_BIN`: Override the path to the `codex` executable (default: `codex`).
- `CODEX_BRIDGE_ALLOWED_ROOTS`: Comma/colon-separated list of allowed root directories. When set, any `cwd` outside these roots is rejected.

## Security Notes

- This bridge never reads, stores, or transmits your OpenAI API keys; authentication is delegated entirely to your local Codex CLI.
- Keep `run_codex_task` / `start_codex_task` on Antigravity's default **Ask** confirmation policy when working on sensitive repositories.

## License

MIT
