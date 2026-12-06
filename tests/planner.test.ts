import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPlanner } from "../src/cli/planner.js";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("planner launcher", () => {
  it("starts the bundled agent with the session profile and the current directory scope", async () => {
    vi.stubEnv("AGY_BIN", "agy-test-executable");
    vi.stubEnv("CODEX_BRIDGE_ALLOWED_ROOTS", "another-workspace");
    vi.mocked(spawn).mockImplementation(() => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("close", 0, null));
      return child as ReturnType<typeof spawn>;
    });

    const workspace = realpathSync(process.cwd());
    const settings = fileURLToPath(new URL("../profiles/planner-settings.json", import.meta.url));
    await expect(runPlanner([])).resolves.toBe(0);
    expect(spawn).toHaveBeenCalledWith(
      "agy-test-executable",
      ["--agent", "agy-codex-bridge-planner", "--settings", settings],
      expect.objectContaining({
        cwd: workspace,
        env: expect.objectContaining({ CODEX_BRIDGE_ALLOWED_ROOTS: workspace }),
        stdio: "inherit",
      })
    );
  });

  it("rejects an attempt to pass another settings profile", async () => {
    await expect(runPlanner(["--settings", "another-profile.json"])).rejects.toThrow("Usage:");
    expect(spawn).not.toHaveBeenCalled();
  });
});
