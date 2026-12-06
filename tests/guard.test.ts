import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validateWorkingDirectory } from "../src/security/guard.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-bridge-guard-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("validateWorkingDirectory", () => {
  it("allows directories inside allowedRoots", () => {
    const root = makeTempDir();
    const sub = path.join(root, "subproject");
    fs.mkdirSync(sub);

    const validated = validateWorkingDirectory(sub, { allowedRoots: [root] });
    expect(validated).toBe(fs.realpathSync(sub));
  });

  it("blocks directories outside allowedRoots", () => {
    const root = makeTempDir();
    const outside = makeTempDir();

    expect(() =>
      validateWorkingDirectory(outside, { allowedRoots: [root] })
    ).toThrow(/outside CODEX_BRIDGE_ALLOWED_ROOTS/);
  });

  it("throws when directory does not exist", () => {
    expect(() =>
      validateWorkingDirectory("/path/that/does/not/exist-xyz")
    ).toThrow(/does not exist/);
  });
});
