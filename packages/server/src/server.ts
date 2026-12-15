import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientMessage, ServerMessage } from "./protocol.js";
import type { Session } from "./session.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

export interface ServeOptions {
  host: string;
  port: number;
  webDir: string;
  dev?: boolean;
}

function validMessage(m: unknown): m is ClientMessage {
  if (!m || typeof m !== "object" || Array.isArray(m)) return false;
  const msg = m as Record<string, unknown>;
  const short = (v: unknown, max = 128) => typeof v === "string" && v.length > 0 && v.length <= max && !v.includes("\0");
  const request = typeof msg.reqId === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(msg.reqId);
  switch (msg.type) {
    case "login":
    case "interrupt":
    case "typing":
      return true;
    case "job/cancel":
      return short(msg.jobId);
    case "send":
      return request && short(msg.text, 128_000);
    case "fs/read":
      return request && short(msg.path, 4096);
    case "fs/search":
      return request && short(msg.query, 512);
    case "settings":
      return !!msg.settings && typeof msg.settings === "object" && !Array.isArray(msg.settings)
        && Object.entries(msg.settings).every(([key, value]) =>
          key === "model" ? short(value) : (key === "tier" || key === "effort") && (value === null || short(value)));
    default:
      return false;
  }
}

export function serve(session: Session, opts: ServeOptions): Promise<{ url: string; close: () => void }> {
  const webRoot = resolve(opts.webDir);

  const protocol = "flow." + randomBytes(32).toString("hex");
  const allowed = (req: IncomingMessage, requireOrigin = false) => {
    const host = req.headers.host;
    const port = req.socket.localPort;
    const valid = (p: number) => host === `127.0.0.1:${p}` || host === `localhost:${p}`;
    if (!port || (!valid(port) && !(opts.dev && valid(5173)))) return false;
    return (!requireOrigin && !req.headers.origin) || req.headers.origin === `http://${host}`;
  };

  const http = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    if (!allowed(req)) {
      res.writeHead(403).end();
      return;
    }
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
      if (path.includes("\0")) throw new Error();
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (path === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      return;
    }
    if (path === "/flow-session") {
      if (req.method !== "POST" || !allowed(req, true) || req.headers["x-flow-client"] !== "web") {
        res.writeHead(403).end();
        return;
      }
      res.writeHead(200, { "cache-control": "no-store", "content-type": "text/plain" }).end(protocol);
      return;
    }
    let file = resolve(webRoot, "." + path);
    if (file !== webRoot && !file.startsWith(webRoot + sep)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const s = await stat(file);
      if (s.isDirectory()) file = join(file, "index.html");
    } catch {
      file = join(webRoot, "index.html");
    }
    try {
      const target = await realpath(file);
      if (!target.startsWith((await realpath(webRoot)) + sep)) {
        res.writeHead(403).end();
        return;
      }
      const body = await readFile(target);
      res.writeHead(200, {
        "content-type": MIME[extname(file)] ?? "application/octet-stream",
        "cache-control": file.endsWith("index.html") ? "no-cache" : "public, max-age=31536000, immutable",
      });
      res.end(body);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Flow web UI not built. Run: npm run build");
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  http.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    if (req.url !== "/ws" || !allowed(req, true) || req.headers["sec-websocket-protocol"] !== protocol) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
  });

  function onConnection(ws: WebSocket) {
    const send = (m: ServerMessage) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
    };
    ws.on("error", () => ws.terminate());
    send({ type: "snapshot", snapshot: session.snapshot() });
    const unsubscribe = session.subscribe(send);
    ws.on("message", (raw, binary) => {
      let msg: unknown;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        ws.close(1007, "Invalid JSON");
        return;
      }
      if (binary || !validMessage(msg)) {
        ws.close(1008, "Invalid request");
        return;
      }
      void session.handle(msg, send).catch(() => ws.close(1011, "Request failed"));
    });
    ws.on("close", unsubscribe);
  }

  return new Promise((resolvePromise, reject) => {
    http.once("error", reject);
    http.listen(opts.port, opts.host, () => {
      const addr = http.address();
      const port = typeof addr === "object" && addr ? addr.port : opts.port;
      resolvePromise({
        url: `http://${opts.host === "0.0.0.0" ? "localhost" : opts.host}:${port}`,
        close: () => {
          for (const ws of wss.clients) ws.terminate();
          wss.close();
          http.close();
        },
      });
    });
  });
}
