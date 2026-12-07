import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CodexJobManager, type Job } from "../src/codex/jobs.js";

let cwd: string;
let manager: CodexJobManager;

beforeEach(async () => {
  cwd = await mkdtemp(path.join(os.tmpdir(), "agy-bridge-jobs-"));
  manager = new CodexJobManager();
  vi.stubEnv("CODEX_BIN", process.execPath);
});

afterEach(async () => {
  manager.shutdown();
  await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  vi.unstubAllEnvs();
});

async function waitFor(job: Job, condition: (state: Job) => boolean): Promise<Job> {
  const limit = Date.now() + 6_000;
  while (!condition(job) && Date.now() < limit) {
    job = await manager.status(job.id, 0.1, job.revision);
  }
  expect(condition(job), JSON.stringify(job)).toBe(true);
  return job;
}

it("reports command progress before a checkpoint and continues the saved exec session", async () => {
  await writeFile(path.join(cwd, "exec"), `
    const fs = require("node:fs");
    const send = (event) => console.log(JSON.stringify(event));
    const message = (text) => send({type:"item.completed", item:{type:"agent_message",text}});
    send({type:"thread.started", thread_id:"saved-thread"});
    if (process.argv[2] === "resume") {
      message("verification completed");
    } else {
      send({type:"item.started",item:{type:"command_execution",command:"check numbers"}});
      const ticker = setInterval(() => {
        if (!fs.existsSync("release")) return;
        clearInterval(ticker);
        message("BRIDGE_NEEDS_INPUT: Which GPU should I use?");
      }, 30);
    }
  `);
  const job = await manager.startAsync({ task: "Benchmark", cwd, checkpointConditions: ["GPU unavailable"] });
  await waitFor(job, (state) => state.progress.some((item) => item.message.includes("check numbers")));
  expect(job.status).toBe("running");
  expect(job.sessionId).toBe("saved-thread");
  expect(() => manager.continue(job.id, "use GPU")).toThrow("active job");
  await writeFile(path.join(cwd, "release"), "");
  await waitFor(job, (state) => state.status === "needs_input");
  expect(job.checkpoint).toContain("Which GPU");
  manager.continue(job.id, "Use GPU 1");
  await waitFor(job, (state) => Boolean(state.finishedAt));
  expect(job.result?.stdout).toContain("verification completed");
  expect(job.turn).toBe(2);
});

it("cancels a running exec job and retains its partial file changes", async () => {
  execFileSync("git", ["init"], { cwd, stdio: "ignore" });
  await writeFile(path.join(cwd, "exec"), `
    require("node:fs").writeFileSync("partial.txt","draft");
    console.log(JSON.stringify({type:"item.completed",item:{type:"file_change",changes:[{path:"partial.txt"}]}}));
    setInterval(() => {}, 1000);
  `);
  const job = await manager.startAsync({ task: "Write a draft", cwd });
  await waitFor(job, (state) => state.progress.some((item) => item.message === "partial.txt"));
  expect(manager.cancel(job.id).status).toBe("cancelling");
  await waitFor(job, (state) => Boolean(state.finishedAt));
  expect(job.status).toBe("cancelled");
  expect(job.sessionId).toBeUndefined();
  expect(job.result?.changedFiles).toContain("partial.txt");
});

it("relays App Server decisions and steers the same active turn", async () => {
  await writeFile(path.join(cwd, "app-server"), `
    const lines = require("node:readline").createInterface({input: process.stdin});
    const send = (event) => console.log(JSON.stringify(event));
    const threadId = "thread-1";
    const turnId = "turn-1";
    let steered = false;
    lines.on("line", (line) => {
      const { id, method, params, result } = JSON.parse(line);
      if (method === "initialize") send({id,result:{}});
      if (method === "thread/start") send({id,result:{thread:{id:threadId}}});
      if (method === "turn/start") {
        send({id,result:{turn:{id:turnId}}});
        send({id:7,method:"item/commandExecution/requestApproval",params:{threadId,turnId,command:"check",availableDecisions:["accept","decline"]}});
      }
      if (method === "turn/steer") {
        steered = params.expectedTurnId === turnId && params.input[0].text === "Check the second case";
        send({id,result:{turnId}});
      }
      if (id === 7 && result?.decision === "accept" && steered) {
        send({method:"item/completed",params:{threadId,turnId,item:{type:"agentMessage",text:"steered and verified"}}});
        send({method:"turn/completed",params:{threadId,turn:{id:turnId,status:"completed"}}});
      }
    });
  `);
  const job = await manager.startAsync({ task: "Check", cwd, ephemeral: false }, { backend: "app-server" });
  await waitFor(job, (state) => state.status === "awaiting_decision");
  await manager.steer(job.id, "Check the second case");
  expect(() => manager.respond(job.id, "number:7", { decision: "cancel" })).toThrow("available");
  manager.respond(job.id, "number:7", { decision: "accept" });
  await waitFor(job, (state) => Boolean(state.finishedAt));
  expect(job.result?.stdout).toBe("steered and verified");
  expect(job.sessionId).toBe("thread-1");
  expect(job.turn).toBe(1);
}, 12_000);
