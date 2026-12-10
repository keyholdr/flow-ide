import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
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
}

export function serve(session: Session, opts: ServeOptions): Promise<{ url: string; close: () => void }> {
  const webRoot = resolve(opts.webDir);

  const http = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, status: session.snapshot().status }));
      return;
    }
    let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
    let file = join(webRoot, path);
    if (!file.startsWith(webRoot)) {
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
      const body = await readFile(file);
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

  const wss = new WebSocketServer({ noServer: true });
  http.on("upgrade", (req, socket, head) => {
    // Only pages served by this Flow server (or the Vite dev server) may connect.
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (origin && host) {
      const o = new URL(origin);
      const allowed = o.host === host || ((o.hostname === "localhost" || o.hostname === "127.0.0.1") && o.port === "5173");
      if (!allowed) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
    }
    if (new URL(req.url ?? "/", "http://x").pathname !== "/ws") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
  });

  function onConnection(ws: WebSocket) {
    const send = (m: ServerMessage) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
    };
    send({ type: "snapshot", snapshot: session.snapshot() });
    const unsubscribe = session.subscribe(send);
    ws.on("message", (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      void session.handle(msg, send);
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
          wss.close();
          http.close();
        },
      });
    });
  });
}
