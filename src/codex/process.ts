import { execFile, type ChildProcess } from "node:child_process";
import path from "node:path";

export function appendBounded(current: string, chunk: string): string {
  return (current + chunk).slice(-250_000);
}

export function stopProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  const pid = child.pid;
  if (process.platform === "win32") {
    const taskkill = process.env.SystemRoot
      ? path.join(process.env.SystemRoot, "System32", "taskkill.exe")
      : "taskkill.exe";
    const stopChild = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    };
    const fallback = setTimeout(stopChild, 1_500).unref();
    child.once("exit", () => clearTimeout(fallback));
    execFile(taskkill, ["/pid", String(pid), "/t", "/f"], { windowsHide: true, timeout: 2_000 }, (error) => {
      if (error) stopChild();
    });
    return;
  }

  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") child.kill(name);
    }
  };
  signal("SIGTERM");
  // A terminated parent can leave descendants that still hold the stdio pipes.
  setTimeout(() => signal("SIGKILL"), 2_000).unref();
}
