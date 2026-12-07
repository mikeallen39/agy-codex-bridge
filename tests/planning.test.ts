import { describe, expect, it, vi } from "vitest";
import { discussPlan, type PlanningTurn } from "../src/planning/workflow.js";

function response(summary: string, sessionId: string): PlanningTurn {
  return { result: { summary, steps: [], findings: [], decisions: [] }, sessionId, durationMs: 1 };
}

describe("read-only planning workflow", () => {
  it("collects independent proposals, cross-reviews them and gives AGY both reviews for synthesis", async () => {
    const agy = vi.fn<(prompt: string) => Promise<PlanningTurn>>()
      .mockResolvedValueOnce(response("AGY proposal evidence", "a"))
      .mockResolvedValueOnce(response("AGY review findings", "a"))
      .mockResolvedValueOnce(response("Final plan", "a"));
    const codex = vi.fn<(prompt: string) => Promise<PlanningTurn>>()
      .mockResolvedValueOnce(response("Codex proposal evidence", "c"))
      .mockResolvedValueOnce(response("Codex review findings", "c"));

    const report = await discussPlan("Verify overlap", "source fixture", agy, codex);

    expect(agy.mock.calls[0][0]).toEqual(codex.mock.calls[0][0]);
    expect(agy.mock.calls[0][0]).toContain("source fixture");
    expect(agy.mock.calls[1][0]).toContain('Peer proposal:\n{"summary":"Codex proposal evidence"');
    expect(codex.mock.calls[1][0]).toContain('Peer proposal:\n{"summary":"AGY proposal evidence"');
    expect(agy.mock.calls[2][0]).toContain("AGY review findings");
    expect(agy.mock.calls[2][0]).toContain("Codex review findings");
    expect(report.final.result.summary).toBe("Final plan");
    expect(report.reviews.codex?.sessionId).toBe("c");
  });

  it("uses the same proposal prompt for the AGY-only baseline", async () => {
    const solo = vi.fn<(prompt: string) => Promise<PlanningTurn>>().mockResolvedValue(response("Solo plan", "solo"));
    const paired = vi.fn<(prompt: string) => Promise<PlanningTurn>>().mockResolvedValue(response("Plan", "pair"));
    const report = await discussPlan("Task", "Context", solo);
    await discussPlan("Task", "Context", paired, paired);
    expect(solo).toHaveBeenCalledTimes(1);
    expect(solo.mock.calls[0][0]).toEqual(paired.mock.calls[0][0]);
    expect(report.final).toEqual(report.proposals.agy);
    expect(report.reviews).toEqual({});
  });
});
