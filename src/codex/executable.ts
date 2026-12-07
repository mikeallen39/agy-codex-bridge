import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

export function findWindowsCodexExecutable(
  pathValue: string,
  appData: string | undefined,
  arch: string
): string | undefined {
  const directories = pathValue
    .split(";")
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter((entry) => path.isAbsolute(entry));

  for (const directory of directories) {
    const executable = path.join(directory, "codex.exe");
    if (existsSync(executable)) return executable;
  }

  const target = arch === "x64" ? "x86_64" : arch === "arm64" ? "aarch64" : undefined;
  if (!target) return undefined;

  if (appData && path.isAbsolute(appData)) directories.push(path.join(appData, "npm"));
  const platformPackage = `@openai/codex-win32-${arch}`;
  const executablePath = path.join("vendor", `${target}-pc-windows-msvc`, "bin", "codex.exe");
  for (const directory of new Set(directories)) {
    const npmPackage = path.join(directory, "node_modules", "@openai", "codex");
    const manifest = path.join(npmPackage, "package.json");
    if (!existsSync(manifest)) continue;

    // Resolve the native dependency from the npm launcher, including hoisted installs.
    let nativePackage = npmPackage;
    try {
      nativePackage = path.dirname(createRequire(manifest).resolve(`${platformPackage}/package.json`));
    } catch {
      // The npm launcher also supports distributions with a bundled vendor directory.
    }
    const executable = path.join(nativePackage, executablePath);
    if (existsSync(executable)) return executable;
  }

  return undefined;
}

export function resolveCodexExecutable(): string {
  const override = process.env.CODEX_BIN;
  if (override) return override;
  if (process.platform !== "win32") return "codex";

  return findWindowsCodexExecutable(process.env.PATH ?? "", process.env.APPDATA, process.arch) ?? "codex";
}
