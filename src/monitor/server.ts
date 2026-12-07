import { readFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { parseArgs } from "node:util";
import { RunIndex } from "./index.js";
import { runsDirectory } from "./journal.js";

const host = "127.0.0.1";
const assetDirectory = new URL("../../ui/", import.meta.url);
const assets = [
  { pathname: "/", file: "index.html", type: "text/html; charset=utf-8" },
  { pathname: "/monitor.css", file: "monitor.css", type: "text/css; charset=utf-8" },
  { pathname: "/monitor.js", file: "monitor.js", type: "text/javascript; charset=utf-8" },
];

function event(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function startMonitor(directory = runsDirectory(), port = 0) {
  const index = new RunIndex(directory);
  await index.refresh();
  const pages = new Map(await Promise.all(assets.map(async (asset) => [
    asset.pathname,
    { ...asset, body: await readFile(new URL(asset.file, assetDirectory)) },
  ] as const)));
  const clients = new Set<ServerResponse>();
  let authority = "";
  let scan: Promise<void> | undefined;
  let lastError: string | undefined;

  function broadcast(frame: string) {
    for (const response of clients) {
      if (response.writableLength > 1024 * 1024) response.destroy();
      else response.write(frame);
    }
  }

  const server = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    const origin = `http://${authority}`;
    if (request.headers.host !== authority || (request.headers.origin && request.headers.origin !== origin)) {
      response.writeHead(403).end();
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const pathname = (request.url ?? "").split("?", 1)[0];
    const asset = pages.get(pathname);
    if (asset) {
      response.writeHead(200, { "Content-Type": asset.type });
      response.end(request.method === "GET" ? asset.body : undefined);
    } else if (pathname === "/api/runs") {
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      response.end(request.method === "GET" ? JSON.stringify(index.snapshot()) : undefined);
    } else if (pathname === "/events" && request.method === "GET") {
      response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" });
      response.write(event("snapshot", index.snapshot()));
      if (lastError) response.write(event("journal-status", { error: lastError }));
      clients.add(response);
      response.on("close", () => clients.delete(response));
    } else response.writeHead(404).end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      authority = `${host}:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
  const refresh = setInterval(() => {
    if (scan) return;
    scan = index.refresh().then((update) => {
      if (update.runs.length || update.removed.length) broadcast(event("runs", update));
      if (lastError) broadcast(event("journal-status", { error: null }));
      lastError = undefined;
    }).catch((error: NodeJS.ErrnoException) => {
      const next = `Run records could not be read (${error.code ?? "read error"}).`;
      if (lastError !== next) broadcast(event("journal-status", { error: next }));
      lastError = next;
    }).finally(() => { scan = undefined; });
  }, 400);
  const heartbeat = setInterval(() => broadcast(": heartbeat\n\n"), 15_000);
  server.on("close", () => {
    clearInterval(refresh);
    clearInterval(heartbeat);
  });

  return {
    url: `http://${authority}`,
    close: () => new Promise<void>((resolve, reject) => {
      for (const response of clients) response.end();
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

export async function runMonitor(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { port: { type: "string" } } });
  const port = Number(values.port ?? 0);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("Use --port with an integer between 0 and 65535.");
  const monitor = await startMonitor(runsDirectory(), port);
  console.log(`Codex monitor: ${monitor.url}`);
}
