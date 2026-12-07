import { lstat, open, readdir } from "node:fs/promises";
import path from "node:path";
import type { AsyncJobStatus } from "../codex/types.js";
import { runFilePattern, type RunEvent, type RunEvidence } from "./journal.js";

export interface RunSnapshot {
  id: string;
  cwd: string;
  project: string;
  backend: "exec" | "app-server";
  operation: string;
  turn: number;
  status: AsyncJobStatus | "disconnected";
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  pid?: number;
  sessionId?: string;
  evidence?: RunEvidence;
  timeline: {
    at: string;
    turn: number;
    kind: string;
    message: string;
  }[];
}

interface RunFile {
  offset: number;
  remainder: Buffer;
  writerPid?: number;
  reportedStatus?: AsyncJobStatus;
  snapshot?: RunSnapshot;
}

export function isActive(status: RunSnapshot["status"]): boolean {
  return status === "running" || status === "awaiting_decision" || status === "cancelling";
}

function applyEvent(record: RunFile, id: string, event: RunEvent): void {
  if (event.type === "started") {
    record.writerPid = event.writerPid;
    record.reportedStatus = "running";
    record.snapshot = {
      id, cwd: event.cwd, project: event.project, backend: event.backend, operation: event.operation,
      turn: event.turn, status: "running", startedAt: event.at, updatedAt: event.at,
      sessionId: record.snapshot?.sessionId,
      timeline: record.snapshot?.timeline ?? [],
    };
  }
  const run = record.snapshot;
  if (!run) return;
  run.updatedAt = event.at;

  let activity;
  switch (event.type) {
    case "started":
      activity = { kind: "turn", message: `Turn ${event.turn} started` };
      break;
    case "process":
      run.pid = event.pid;
      break;
    case "session":
      run.sessionId = event.sessionId;
      break;
    case "progress":
      activity = event.progress;
      break;
    case "state":
      record.reportedStatus = event.status;
      activity = { kind: "state", message: event.status };
      break;
    case "finished":
      record.reportedStatus = event.status;
      run.finishedAt = event.at;
      run.evidence = event.evidence;
      activity = { kind: "state", message: event.status };
      break;
  }
  if (activity) {
    run.timeline.push({ ...activity, at: event.at, turn: run.turn });
    if (run.timeline.length > 150) run.timeline.shift();
  }
}

const maximumChunk = 512 * 1024;
async function readPending(file: string, record: RunFile, size: number, id: string): Promise<boolean> {
  const handle = await open(file, "r");
  try {
    const bytes = Buffer.alloc(Math.min(maximumChunk, size - record.offset));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, record.offset);
    if (!bytesRead) return false;
    record.offset += bytesRead;
    const content = Buffer.concat([record.remainder, bytes.subarray(0, bytesRead)]);
    let start = 0;
    let end: number;
    let changed = false;
    while ((end = content.indexOf(10, start)) !== -1) {
      try {
        const event: RunEvent = JSON.parse(content.toString("utf8", start, end));
        if (event && typeof event.at === "string" && typeof event.type === "string") {
          applyEvent(record, id, event);
          changed = true;
        }
      } catch {
        // A malformed record should not hide the rest of the journal.
      }
      start = end + 1;
    }
    record.remainder = content.length - start <= maximumChunk ? Buffer.from(content.subarray(start)) : Buffer.alloc(0);
    return changed;
  } finally {
    await handle.close();
  }
}

function writerExited(pid: number | undefined): boolean {
  if (!pid || !Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export class RunIndex {
  private readonly files = new Map<string, RunFile>();

  constructor(private readonly directory: string) {}

  snapshot(): RunSnapshot[] {
    return [...this.files.values()].flatMap(({ snapshot }) => snapshot ? [snapshot] : []);
  }

  async refresh(): Promise<{ runs: RunSnapshot[]; removed: string[] }> {
    const entries = await readdir(this.directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const seen = new Set<string>();
    const runs: RunSnapshot[] = [];
    const removed: string[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !runFilePattern.test(entry.name)) continue;
      const id = entry.name.slice(0, -6);
      const file = path.join(this.directory, entry.name);
      try {
        const stat = await lstat(file);
        if (!stat.isFile()) continue;
        seen.add(id);
        let record = this.files.get(id);
        if (!record || record.offset > stat.size) {
          if (record?.snapshot) removed.push(id);
          record = { offset: 0, remainder: Buffer.alloc(0) };
          this.files.set(id, record);
        }
        const changed = record.offset < stat.size && await readPending(file, record, stat.size, id);
        if (!record.snapshot || !record.reportedStatus) continue;
        const status = isActive(record.reportedStatus) && writerExited(record.writerPid)
          ? "disconnected" : record.reportedStatus;
        if (changed || record.snapshot.status !== status) {
          record.snapshot.status = status;
          runs.push(record.snapshot);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    for (const id of this.files.keys()) {
      if (seen.has(id)) continue;
      this.files.delete(id);
      removed.push(id);
    }
    return { runs, removed };
  }
}
