import { describe, expect, it } from "vitest";
import {
  buildExecArgs,
  buildResumeArgs,
  buildReviewArgs,
  buildStructuredPrompt,
} from "../src/codex/adapter.js";

describe("codex adapter", () => {
  it("builds a structured prompt with target files and acceptance criteria", () => {
    const prompt = buildStructuredPrompt({
      task: "Add JWT refresh token rotation",
      cwd: "/tmp/demo",
      targetFiles: ["src/auth/jwt.ts", "tests/auth.test.ts"],
      acceptanceCriteria: "npm test passes with 0 failures",
    });

    expect(prompt).toContain("## Task Goal");
    expect(prompt).toContain("Add JWT refresh token rotation");
    expect(prompt).toContain("- src/auth/jwt.ts");
    expect(prompt).toContain("## Acceptance Criteria");
    expect(prompt).toContain("npm test passes with 0 failures");
  });

  it("builds codex exec args with workspace-write sandbox and reasoning effort", () => {
    const args = buildExecArgs({
      task: "Fix pagination bug",
      cwd: "/tmp/demo",
      sandbox: "workspace-write",
      reasoningEffort: "high",
      ephemeral: true,
    });

    expect(args.slice(0, 8)).toEqual([
      "exec",
      "--sandbox",
      "workspace-write",
      "--skip-git-repo-check",
      "--json",
      "-c",
      "model_reasoning_effort=high",
      "--ephemeral",
    ]);
    expect(args[args.length - 1]).toContain("Fix pagination bug");
  });

  it("builds codex exec resume args", () => {
    const args = buildResumeArgs({
      sessionId: "sess_123",
      prompt: "Also add edge case tests",
      cwd: "/tmp/demo",
    });

    expect(args).toEqual([
      "exec",
      "resume",
      "--skip-git-repo-check",
      "--json",
      "-c",
      'sandbox_mode="workspace-write"',
      "-c",
      "model_reasoning_effort=medium",
      "--",
      "sess_123",
      "Also add edge case tests",
    ]);
  });

  it("builds codex review args for uncommitted and base branch modes", () => {
    expect(buildReviewArgs({ cwd: "/tmp/demo" })).toEqual([
      "review",
      "--uncommitted",
    ]);

    expect(
      buildReviewArgs({
        cwd: "/tmp/demo",
        baseBranch: "main",
        title: "Auth refactor",
      })
    ).toEqual(["review", "--base", "main", "--title", "Auth refactor"]);
  });
});
