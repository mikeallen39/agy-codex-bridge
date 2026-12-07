---
name: codex-delegate
description: >-
  Plan coding and testing tasks for Codex CLI, follow their progress, and verify
  the resulting changes. Use for implementation, follow-up edits, and code
  review when the Codex bridge tools are available.
---

# Delegate to Codex CLI

1. Read the relevant code, check the current Git status, and break the change into tasks that touch one to three files each. Give each task an absolute workspace path, target files, and concrete acceptance criteria with any relevant test commands.
2. Use `run_codex_task` for short tasks. For longer tasks, call `start_codex_task` and keep the returned `job_id`. Query `get_codex_task_status` for recent progress and verification evidence. Pass the last `revision` as `after_revision` with a short `wait_sec` when waiting for a change. Plan independent work while the job runs. Use `cancel_codex_task` when the user requests cancellation or the task plan calls for stopping, then wait for the final status before sending another worker into the same files.
3. Set `ephemeral: false` when follow-up work is likely. Give longer jobs explicit `checkpoint_conditions` at which Codex should return a decision to the planner. On `needs_input`, inspect the evidence and use `continue_codex_task` with the same job ID once the decision is made. Use `resume_codex_task` with a saved `session_id` and the same workspace for standalone CLI sessions.
4. Use `review_changes_with_codex` for an independent code review. Pass the workspace path alone to review uncommitted changes. Verify each finding against the actual patch before assigning a follow-up.
5. Check the execution exit code, observed commands and their exit codes, and the working-tree changes recorded during the run. Match each acceptance check to its observed command, and inspect the actual patch and any untracked files. If the job failed or timed out, inspect the diagnostic output before accepting the work.
6. Choose `backend: "app-server"` when the task needs live steering. Use `steer_codex_task` to send a correction to its active turn. On `awaiting_decision`, show the exact pending request to the user and relay only their explicit response through `respond_to_codex_decision`.
7. For concurrent edits, set `isolate_worktree: true` for each independent job. Its base is the current committed HEAD. Confirm that the task's prerequisites are committed. After it completes, use `review_codex_worktree` and verify the findings. Before merging, show the user the reviewed commit and obtain approval for that exact commit. After any branch movement, review a new candidate. Use `remove_codex_worktree` when the user requests cleanup of an integrated worktree.
