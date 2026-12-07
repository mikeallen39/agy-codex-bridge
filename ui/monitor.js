const byId = (id) => document.getElementById(id);
const labels = {
  running: "Running",
  awaiting_decision: "Awaiting decision",
  needs_input: "Needs input",
  cancelling: "Cancelling",
  completed: "Completed",
  failed: "Failed",
  timed_out: "Timed out",
  cancelled: "Cancelled",
  disconnected: "Disconnected",
};
const activityLabels = {
  turn: "Turn", command: "Command", files: "File changes", message: "Update", error: "Error", state: "Status",
};
const runs = new Map();
const taskList = byId("task-list");
const timeline = byId("timeline");
const evidencePanel = byId("evidence");
const filters = [...document.querySelectorAll("[data-filter]")];
let filter = "all";
let selectedId = new URL(location.href).searchParams.get("run");
let renderedRun;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function category(status) {
  if (["running", "cancelling"].includes(status)) return "active";
  if (["awaiting_decision", "needs_input", "disconnected"].includes(status)) return "attention";
  return "finished";
}

function projectName(run) {
  return run.project.split(/[/\\]/).filter(Boolean).at(-1) || run.project;
}

function duration(run) {
  const end = run.finishedAt || (run.status === "disconnected" ? run.updatedAt : undefined);
  const seconds = Math.max(0, Math.floor(((end ? Date.parse(end) : Date.now()) - Date.parse(run.startedAt)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
function statusBadge(status) {
  return node("span", `badge ${status}`, labels[status] ?? status);
}

function compactCommand(command) {
  return command.replace(/"[^"\r\n]*[/\\](pwsh\.exe|powershell\.exe|cmd\.exe|bash|sh)"(?=\s)/gi, "$1");
}

function select(id) {
  selectedId = id;
  const url = new URL(location.href);
  if (id) url.searchParams.set("run", id);
  else url.searchParams.delete("run");
  history.replaceState(null, "", url);
  render();
}

function taskButton(run) {
  const button = node("button", "task");
  button.type = "button";
  button.dataset.run = run.id;
  button.title = run.id;
  button.setAttribute("aria-current", String(run.id === selectedId));
  const title = node("span", "task-name", projectName(run));
  const location = node("span", "task-location", run.project);
  location.title = run.project;
  const footer = node("span", "task-footer");
  footer.append(statusBadge(run.status), node("span", "task-clock", duration(run)));
  button.append(title, location, footer);
  button.addEventListener("click", () => select(run.id));
  return button;
}

function showActivity(run, different) {
  const follow = different || timeline.scrollHeight - timeline.clientHeight - timeline.scrollTop < 32;
  const previousScroll = timeline.scrollTop;
  const entries = run.timeline.map((item) => {
    const row = node("li", `event ${item.kind}`);
    const header = node("div", "event-head");
    const time = node("time", null, clock.format(new Date(item.at)));
    time.dateTime = item.at;
    const kind = activityLabels[item.kind] ?? item.kind;
    header.append(node("span", "event-kind", item.turn === run.turn ? kind : `Turn ${item.turn} · ${kind}`), time);
    const message = item.kind === "state" ? labels[item.message] ?? item.message : item.message;
    const body = node("div", "event-message", item.kind === "command" ? compactCommand(message) : message);
    if (item.kind === "command") body.title = message;
    row.append(header, body);
    return row;
  });
  timeline.replaceChildren(...(entries.length ? entries : [node("li", "placeholder", "Waiting for activity.")]));
  timeline.scrollTop = follow ? timeline.scrollHeight : previousScroll;
}

function showEvidence(run) {
  const { evidence } = run;
  if (!evidence) {
    const message = category(run.status) === "active" || run.status === "awaiting_decision"
      ? "Verification appears when this turn ends."
      : "No verification evidence was recorded for this turn.";
    evidencePanel.replaceChildren(node("p", null, message));
    return;
  }
  const exit = evidence.exitCode === null ? "Exit code unavailable" : `Exit code ${evidence.exitCode}`;
  const elapsed = `${(evidence.durationMs / 1000).toFixed(1)}s`;
  evidencePanel.replaceChildren(node("div", evidence.exitCode === 0 ? "result" : "result error", `${exit} · ${elapsed}`));

  evidencePanel.append(node("h3", null, "Changed files"));
  if (evidence.changedFiles?.length) {
    const list = node("ul", "files-list");
    for (const file of evidence.changedFiles) list.append(node("li", null, file));
    evidencePanel.append(list);
  } else {
    evidencePanel.append(node("p", null, evidence.changedFiles === null ? "Git comparison unavailable." : "No changes during this turn."));
  }

  evidencePanel.append(node("h3", null, "Git summary"), node("pre", null, evidence.gitSummary));
  evidencePanel.append(node("h3", null, "Observed commands"));
  if (evidence.commands.length) {
    const list = node("ul", "commands-list");
    for (const command of evidence.commands) {
      const row = node("li");
      const result = command.exit_code === null ? command.status : `Exit ${command.exit_code} · ${command.status}`;
      const text = node("span", null, compactCommand(command.command));
      text.title = command.command;
      row.append(node("span", "check-code", result), text);
      list.append(row);
    }
    evidencePanel.append(list);
  } else evidencePanel.append(node("p", null, "No command results were observed."));

  if (evidence.output) {
    for (const [name, text] of [["Codex output", evidence.output.stdout], ["Diagnostics", evidence.output.stderr]]) {
      if (!text) continue;
      const details = node("details");
      details.append(node("summary", null, name), node("pre", null, text));
      evidencePanel.append(details);
    }
  }
}

function render() {
  const all = [...runs.values()].sort((left, right) => right.startedAt.localeCompare(left.startedAt) || left.id.localeCompare(right.id));
  const counts = { active: 0, attention: 0, finished: 0 };
  for (const run of all) counts[category(run.status)]++;
  byId("running-count").textContent = counts.active;
  byId("attention-count").textContent = counts.attention;
  byId("finished-count").textContent = counts.finished;

  const visible = filter === "all" ? all : all.filter((run) => category(run.status) === filter);
  const run = visible.find((item) => item.id === selectedId) ?? visible[0];
  selectedId = run?.id ?? selectedId;
  byId("task-count").textContent = visible.length;
  const focused = taskList.contains(document.activeElement) ? document.activeElement.dataset.run : undefined;
  const listScroll = taskList.scrollTop;
  taskList.replaceChildren(...(visible.length
    ? visible.map(taskButton)
    : [node("p", "placeholder", all.length ? "No tasks match this filter." : "No tasks yet.")]));
  taskList.scrollTop = listScroll;
  if (focused) [...taskList.children].find((button) => button.dataset.run === focused)?.focus({ preventScroll: true });

  byId("empty").hidden = Boolean(run);
  byId("task-detail").hidden = !run;
  if (!run) {
    renderedRun = undefined;
    byId("empty-title").textContent = all.length ? "No matching tasks" : "Waiting for tasks";
    byId("empty-description").textContent = all.length
      ? "Choose another filter to view recorded tasks."
      : "Start a Codex task in Antigravity. Its progress will appear here.";
    return;
  }
  if (renderedRun === run) return;
  const different = renderedRun?.id !== run.id;
  renderedRun = run;
  byId("project").textContent = projectName(run);
  byId("cwd").textContent = run.cwd;
  byId("task-state").replaceWith(Object.assign(statusBadge(run.status), { id: "task-state" }));
  byId("backend").textContent = run.backend === "app-server" ? "App Server" : "Codex CLI";
  byId("elapsed").textContent = duration(run);
  byId("last-activity").textContent = clock.format(new Date(run.updatedAt));
  byId("run-id").textContent = run.id;
  byId("worker-pid").textContent = run.pid ?? "—";
  byId("session-id").textContent = run.sessionId ?? "—";
  byId("turn").textContent = `Turn ${run.turn}`;
  showActivity(run, different);
  showEvidence(run);
}

for (const button of filters) {
  button.addEventListener("click", () => {
    filter = button.dataset.filter;
    for (const item of filters) item.setAttribute("aria-pressed", String(item === button));
    render();
  });
}

function showConnection(live, label) {
  byId("connection").dataset.live = String(live);
  byId("connection-label").textContent = label;
}

const stream = new EventSource("/events");
stream.addEventListener("snapshot", ({ data }) => {
  runs.clear();
  for (const run of JSON.parse(data)) runs.set(run.id, run);
  byId("journal-error").hidden = true;
  showConnection(true, "Live");
  render();
});
stream.addEventListener("runs", ({ data }) => {
  const update = JSON.parse(data);
  for (const id of update.removed) runs.delete(id);
  for (const run of update.runs) runs.set(run.id, run);
  render();
});
stream.addEventListener("journal-status", ({ data }) => {
  const { error } = JSON.parse(data);
  byId("journal-error").hidden = !error;
  byId("journal-error").textContent = error ?? "";
});
stream.addEventListener("error", () => showConnection(false, "Reconnecting"));

setInterval(() => {
  if (renderedRun) byId("elapsed").textContent = duration(renderedRun);
  for (const button of taskList.querySelectorAll("[data-run]")) {
    const run = runs.get(button.dataset.run);
    if (run) button.querySelector(".task-clock").textContent = duration(run);
  }
}, 1000);
