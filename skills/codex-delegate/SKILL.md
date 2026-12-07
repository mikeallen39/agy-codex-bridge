---
name: codex-delegate
description: >-
  Plan coding and testing tasks for Codex CLI, follow their progress, and verify
  the resulting changes. Use for implementation, follow-up edits, and code
  review when the Codex bridge tools are available.
---

# Delegate to Codex CLI

For any task that executes SSH, use the bundled `agy-codex-bridge-worker` with `start_codex_task` and `backend: "app-server"`, even for a short check. Give it the local workspace as `cwd` and the SSH destination in the task. Tell Codex to request one-time approval for the exact command if the sandbox blocks it.

1. Use Antigravity's read-only file and search tools to inspect the relevant code and break changes into tasks that touch one to three files each. Give each task an absolute workspace path, target files, and concrete acceptance criteria. Ask Codex to collect Git status when needed. Delegate all shell commands, edits, tests, and builds to Codex.
2. Use `run_codex_task` for short tasks that do not need SSH. For longer tasks and SSH tasks, use Antigravity's `invoke_subagent` to start the bundled `agy-codex-bridge-worker` in the inherited workspace. Pass the task scope, sandbox, timeout budget, and explicit checkpoint conditions. Track the native subagent ID and the Codex job ID it reports. Acknowledge dispatch and let the worker report completion or a decision request by native message. Do not use a timer or scheduled follow-up.
3. When the worker reports a checkpoint, ask the user in the main conversation and relay their answer via `send_message` to the same worker, which continues the original job. Resolve ambiguous replies before routing them to one of several pending jobs. Route cancellation and active-job follow-ups to the owning worker too. For a standalone saved Codex session, use `resume_codex_task` with its `session_id` and original workspace.
4. Use `review_changes_with_codex` for an independent code review. Pass the workspace path alone to review uncommitted changes. Verify each finding against the actual patch before assigning a follow-up.
5. Check the execution exit code, observed commands and their exit codes, and the working-tree changes recorded during the run. Match each acceptance check to its observed command, and inspect the actual patch and any untracked files. If the job failed or timed out, inspect the diagnostic output before accepting the work.
6. Choose `backend: "app-server"` when the task needs live steering. Ask the worker to relay a correction. On `awaiting_decision`, show the exact pending request to the user and relay their explicit reply and decision ID to the owning worker.
7. For concurrent edits, set `isolate_worktree: true` for each independent job. Confirm prerequisites are committed in the current HEAD. After completion, ask the owning worker to call `review_codex_worktree` and verify the findings. Before asking the worker to merge, show the user the reviewed commit and obtain approval for that exact commit. After any branch movement, review a new candidate. Route cleanup of an integrated worktree through the owning worker when the user requests it.

For an MCP-only setup without the native worker, the same host conversation can own the job directly. Use `start_codex_task`, follow it with revision-aware `get_codex_task_status` calls, and handle `continue_codex_task` or `respond_to_codex_decision` on the connection that started it. Use `ephemeral: false` for resumable work and pass explicit `checkpoint_conditions`. This path needs the host conversation to remain in charge of status checks.
