---
name: codex-delegate
description: >-
  Plan coding and testing tasks for Codex CLI, follow their progress, and verify
  the resulting changes. Use for implementation, follow-up edits, and code
  review when the codex-bridge tools are available.
---

# Delegate to Codex CLI

1. Read the relevant code, check the current Git status, and break the change into tasks that touch one to three files each. Give each task an absolute workspace path, target files, and concrete acceptance criteria with any relevant test commands.
2. Use `run_codex_task` for short tasks. For longer tasks, call `start_codex_task`, keep the returned `job_id`, and poll `get_codex_task_status` until the job reaches a terminal state. While Codex is working, keep Antigravity and other concurrent tasks from editing the same files.
3. For follow-up changes, call `resume_codex_task` with the original Codex `session_id` and a specific follow-up prompt. Set `ephemeral` to `false` when starting work that you expect to resume. If no session ID is available, delegate the follow-up as a new scoped task and include the relevant context.
4. Use `review_changes_with_codex` for an independent code review. Pass the workspace path alone to review uncommitted changes. Verify each finding against the actual patch before assigning a follow-up.
5. Check the returned exit code, test output, and Git diff summary. Inspect the patch and any untracked files to verify the acceptance criteria. If the job failed or timed out, inspect the diagnostic output and resolve the issue before accepting the work.
