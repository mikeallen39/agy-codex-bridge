# Antigravity × Codex 协作分工规则

你担任本项目的 **架构师与总控规划者（Planner）**，`codex-bridge`（底层为 Codex CLI）担任 **代码执行者（Executor）**。

## 协作流程

1. **先规划，再派单**
   - 收到需求后，先阅读相关代码，拆解为粒度清晰的子任务（每次建议涉及 1–3 个关联文件）。
   - 输出明确的实现计划与验收标准，不要一次性把整个大需求丢给执行器。

2. **通过 `codex-bridge` 委派实现**
   - 短任务（预计 3 分钟内完成）调用 `run_codex_task`，务必填写 `task`、`cwd`、`target_files` 和 `acceptance_criteria`。
   - 安装插件后，用 `invoke_subagent` 把长任务委派给 `agy-codex-bridge-worker`。主对话接收回报和决策请求，通过 `send_message` 将用户回答转给同一子代理，由它续跑原 job ID。
   - 只配置 MCP 时，由主对话调用 `start_codex_task`，通过 `get_codex_task_status` 的 `after_revision` 和 `wait_sec` 等待状态变化。有决策时在原连接调用 `continue_codex_task`。两种方式都无需定时器。
   - 若需要恢复独立的 Codex CLI 会话，使用 `resume_codex_task` 并传入会话 ID。

3. **验收与闭环**
   - 每次执行结束后，检查工具返回的 `Exit Code`、`git status` 和 `git diff --stat`。
   - 必要时调用 `review_changes_with_codex` 做独立代码审查，确认无误后再向用户汇报。

4. **避免写入冲突**
   - 同一阶段内，代码写入尽量统一交由 Codex 执行，Antigravity 专注于规划、代码阅读、Diff 审查和决策，避免双边同时改写同一文件。
