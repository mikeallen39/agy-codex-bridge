# agy-codex-bridge

An open-source **MCP (Model Context Protocol) orchestration bridge** that lets **Google Antigravity** act as the high-level **Planner & Reviewer** while delegating concrete coding, refactoring, and testing subtasks to **OpenAI Codex CLI**.

## Install as an Antigravity plugin

Install Git, Node.js 20 or newer, the Antigravity CLI (`agy`), and Codex CLI. Sign in to Antigravity and run `codex login` on the same machine. Clone the repository, build and link the MCP executable, and install the plugin.

```bash
git clone https://github.com/mikeallen39/agy-codex-bridge.git
cd agy-codex-bridge
npm ci
npm run build
npm link
agy plugin validate --strict .
agy plugin install .
```

Use `/codex-delegate` in a regular Antigravity conversation or choose a starter prompt on the plugin details page. Keep the cloned directory in place while the npm link is active.

## Enable the dedicated planner

From the root of the project you want to work on, start a planner session.

```bash
cd /path/to/your/project
agy-codex-bridge planner
```

The launcher selects the bundled `agy-codex-bridge-planner` agent, applies its session permission rules, and limits which working directories the bridge accepts to the current project and its subdirectories. AGY reads code, delegates tasks, and reviews the resulting changes. Codex handles file edits, test execution, and builds. The dedicated session blocks AGY's direct file-write and shell tools.

Try a read-only request first.

> Inspect how this project runs tests. Delegate a read-only check to Codex and report the test entry point and acceptance criteria.

Run `agy plugin list --json` to check that the plugin lists both the planner and the worker. On Windows the launcher can find `agy.exe` in the standard Antigravity CLI installation directory. Set `AGY_BIN` to the executable path if your CLI is installed elsewhere and is unavailable on `PATH`. The bridge automatically finds native `codex.exe` on `PATH` or inside an npm installation accessible from `PATH` or the standard npm directory.

## Delegate a long task with automatic updates

In a dedicated planner session or a regular Antigravity conversation with `/codex-delegate`, try:

> Run the full test suite with Codex as a background task. Report the command, its exit code, and any failing tests when it finishes. Ask me before changing scope.

The main conversation starts the bundled `agy-codex-bridge-worker` using Antigravity's native subagent feature. The worker starts one Codex job and waits for bridge status changes. It reports the result back to the main conversation as soon as it observes completion, failure, a timeout, or cancellation. Keep the Antigravity session open to receive these messages. You can use the main conversation for independent work during execution.

When Codex reaches a checkpoint, reply to the question in the main conversation. Include the job ID if several jobs are waiting. Antigravity forwards the answer to the same worker, which continues the original job and Codex session. With the App Server backend, the worker can also relay your explicit answer to a pending decision in the active turn.

The dashboard is optional. The job ID belongs to the worker's MCP connection. After a disconnect, saved Codex sessions and worktrees may still be available for recovery. The Codex execution timeout is independent of status monitoring and applies to each turn. The default is 600 seconds and the maximum is 1,800 seconds. Give the planner an estimated runtime so it can set a suitable budget.

## Draft a read-only plan with AGY and Codex

Use the experimental `plan` command to get independent proposals and a cross-reviewed plan before any implementation.

```bash
agy-codex-bridge plan --context notes.txt --context src/example.ts "How should we validate this change?"
agy-codex-bridge plan --agy-only --json --context notes.txt "How should we validate this change?"
```

Both CLIs start in a temporary workspace and receive the same task and explicitly supplied UTF-8 context. Include the source revision and line numbers in excerpts when they matter. Context files can total up to 64 KiB. AGY and Codex draft independently, exchange proposals for review, and keep their respective session IDs. AGY combines the proposals and reviews into ordered steps, verification checks, and open decisions for the user.

The command prints the plan to stdout and phase updates to stderr. Use `--json` for both proposals, both reviews, the final plan, session IDs, timings, and the context fingerprints. Use `--agy-only` for a one-turn baseline with the same proposal prompt. Use `--agy-model <model>` with an ID from `agy models` to keep the AGY model fixed across a comparison. Each turn has a 180-second budget by default, adjustable with `--timeout <seconds>`.

The command only produces planning output. It does not edit the caller's workspace, run proposed tests, or accept decisions on your behalf. The CLIs may retain their normal session history.

## Monitor Codex tasks locally

```bash
agy-codex-bridge ui
```

Open the printed address to see progress from every bridge process using the same runs directory. Select a task to view recent activity, observed command exit codes, changed files, and Git status and diff statistics. Reload the page to reconnect and recover recorded history. The monitor is read-only and binds to `127.0.0.1`. Use `ui --port 4318` if you need a fixed port.

Each `serve` process appends structured events to per-task JSONL files in `~/.agy-codex-bridge/runs/`. The monitor reads those records and streams changes to the browser. Start a new bridge session after upgrading to record new tasks. Run records persist until you remove them, and the most recent 150 activities per task are displayed.

The monitor records command summaries and file paths by default. Raw task prompts, decision payloads, stdout, and stderr are omitted by default. You can opt in to bounded Codex output and diagnostics for non-ephemeral sessions. With a remote bridge, run the monitor on the same host and use SSH port forwarding to view it locally.

## Installing from GitHub after npm publication

After publishing the package to npm, set `command` to `"npx"` and `args` to `["-y", "agy-codex-bridge", "serve"]` in `mcp_config.json` and in both bundled agents under `agents/`. Push that configuration to GitHub so Antigravity can fetch the MCP executable from npm.

```bash
agy plugin install https://github.com/mikeallen39/agy-codex-bridge
```

## Why this exists

`agy-codex-bridge` connects Antigravity's planning and review workflow to local `codex exec` and `codex review` runs.

- **Structured Task Handoff**: Passes task goal, target files, and acceptance criteria cleanly to Codex.
- **Verification Evidence**: Reports exit codes for observed commands, Git-visible changes during each run, and a summary of the working tree.
- **Sync & Async Execution**: Run quick subtasks synchronously or delegate long jobs to a native subagent that reports back to the main conversation.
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
| `get_codex_task_status` | Read recent progress, pending decisions, and final evidence. Use `wait_sec` and `after_revision` to wait briefly for a change. |
| `continue_codex_task` | Run a follow-up in the same saved job, backend, and workspace. |
| `cancel_codex_task` | Request cancellation and collect any partial changes once the job stops. |
| `steer_codex_task` | Send instructions to an active App Server turn. |
| `respond_to_codex_decision` | Relay a user decision or answers to a pending App Server request. |
| `resume_codex_task` | Continue a previous non-ephemeral Codex session via `codex exec resume`. |
| `review_changes_with_codex` | Run `codex review` against uncommitted changes, a base branch, or a commit SHA. |
| `review_codex_worktree` | Prepare a merge candidate for a completed isolated job and review the proposed diff against the current target. |
| `merge_codex_worktree` | Apply the reviewed commit to its original branch after explicit user approval. |
| `remove_codex_worktree` | Clean up an isolated worktree whose changes are represented in the merged result, or an unchanged worktree. |

## Follow and continue a job with MCP tools

For MCP-only setups, start longer jobs with `start_codex_task`. Save the `job_id` and read `recent_progress`, `last_activity_at`, and `revision` from `get_codex_task_status`. Pass the most recent revision as `after_revision` and use `wait_sec` up to 20 seconds to wait for a newer snapshot.

Set `ephemeral: false` when you expect follow-up edits. Supply `checkpoint_conditions` when Codex should end its current turn and return a decision to Antigravity. The bridge saves those sessions and reports a checkpoint as `needs_input`. Use `continue_codex_task` with the job ID and the decision. Use `resume_codex_task` with a saved session ID and the original workspace for standalone CLI sessions.

The default async backend is `exec`. Select `backend: "app-server"` on a recent Codex CLI when you need to steer an active turn. For `awaiting_decision`, show the user the pending request before relaying their approval or answers. Cancellation is asynchronous on both backends. Check the terminal status and inspect partial changes before starting another worker in the same files.

Execution results include both readable output and structured MCP data. Use `commands` to check which shell commands Codex reported for a delegated or resumed task and their exit codes. Use `changed_files` to identify Git-visible working-tree and index changes under the requested directory between the start and end of a run. Paths are relative to the repository root. An empty array means the comparison found no changes. A `null` value means the bridge could not compare the Git state. Inspect the actual diff before accepting the work. Concurrent edits in the same directory can appear in `changed_files`.

## Review and merge isolated work

For a job started by the native worker, send each request below to the owning worker using Antigravity's native messaging.

1. Start each independent job with `isolate_worktree: true`. The bridge creates a local detached worktree from the source repository's committed HEAD. Commit prerequisites in the source repository before starting, and run the dedicated planner from the repository root.
2. When a job completes, call `review_codex_worktree`. The bridge prepares and reviews the exact candidate against the current target commit. Read the review and check the required tests.
3. Once the user approves the exact candidate, call `merge_codex_worktree` with its `reviewed_commit` and `user_approved: true`. The original branch and both worktrees must match the reviewed state. If another job lands first, obtain a new review for the remaining job. If changes conflict, resolve them in the isolated worktree before asking for a new review.
4. Use `remove_codex_worktree` to clean up after integrating the change. Keep the worktree path if you want to inspect a failed or cancelled job manually.

The merge flow uses local Git and the repository's Git identity. Preparing a candidate against an advanced target uses `git merge-tree --write-tree` (Git 2.38 or newer). Job IDs and pending decisions are scoped to the current MCP server connection. Saved Codex sessions and isolated worktrees remain on disk after a reconnect.

## Environment Variables

- `CODEX_BIN` overrides automatic Codex discovery. On Windows, set it to the native `codex.exe` path if your installation uses a custom location.
- `CODEX_BRIDGE_ALLOWED_ROOTS`: List of allowed root directories. Separate paths with commas, semicolons on Windows, or colons on macOS and Linux. When set, the bridge rejects any `cwd` outside these roots.
- `CODEX_BRIDGE_RUNS_DIR` overrides the monitor's JSONL directory. Set the same directory for `serve` and `ui`.
- `CODEX_BRIDGE_MONITOR=off` turns off event recording in `serve`.
- `CODEX_BRIDGE_MONITOR_OUTPUT=1` records bounded Codex messages, stdout, and stderr for non-ephemeral runs. Treat those records as sensitive.

## Security Notes

- This bridge never reads, stores, or transmits your OpenAI API keys; authentication is delegated entirely to your local Codex CLI.
- Keep `run_codex_task` / `start_codex_task` on Antigravity's default **Ask** confirmation policy when working on sensitive repositories.

## License

MIT
