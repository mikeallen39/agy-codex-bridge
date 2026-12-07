import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findWindowsCodexExecutable, resolveCodexExecutable } from "../src/codex/executable.js";

let fixture: string;

beforeEach(() => {
  fixture = fs.mkdtempSync(path.join(os.tmpdir(), "codex bridge executable "));
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(fixture, { recursive: true, force: true });
});

function createFile(file: string, contents = ""): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
  return file;
}

it("finds the native binary behind an npm command shim on a quoted PATH", () => {
  createFile(path.join(fixture, "codex.cmd"));
  const packages = path.join(fixture, "node_modules", "@openai");
  const npmPackage = path.join(packages, "codex");
  const platformPackage = path.join(npmPackage, "node_modules", "@openai", "codex-win32-x64");
  createFile(path.join(npmPackage, "package.json"), "{}");
  createFile(path.join(platformPackage, "package.json"), "{}");
  const binary = createFile(path.join(platformPackage, "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe"));

  expect(findWindowsCodexExecutable(`"${fixture}"`, undefined, "x64")).toBe(binary);
});

it("finds a hoisted ARM64 npm binary in the default npm directory", () => {
  const packages = path.join(fixture, "npm", "node_modules", "@openai");
  const platformPackage = path.join(packages, "codex-win32-arm64");
  createFile(path.join(packages, "codex", "package.json"), "{}");
  createFile(path.join(platformPackage, "package.json"), "{}");
  const binary = createFile(path.join(platformPackage, "vendor", "aarch64-pc-windows-msvc", "bin", "codex.exe"));

  expect(findWindowsCodexExecutable("", fixture, "arm64")).toBe(binary);
});

it("uses a native executable on PATH and keeps explicit overrides", () => {
  const binary = createFile(path.join(fixture, "codex.exe"));
  const override = path.join(fixture, "custom", "codex.exe");
  vi.stubEnv("CODEX_BIN", override);

  expect(findWindowsCodexExecutable(fixture, undefined, "x64")).toBe(binary);
  expect(resolveCodexExecutable()).toBe(override);
});
