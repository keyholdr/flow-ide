import { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";

export type RequestHandler = (method: string, params: unknown) => Promise<unknown>;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  method: string;
  timer?: NodeJS.Timeout;
}

export class RpcError extends Error {
  constructor(
    message: string,
    public code: number | undefined,
    public data: unknown,
  ) {
    super(message);
  }
}

export class RpcClient extends EventEmitter {
  private nextId = 1;
  private pending = new Map<number | string, Pending>();
  private closed = false;
  requestHandler: RequestHandler | null = null;

  constructor(
    private input: Readable,
    private output: Writable,
  ) {
    super();
    input.on("error", (e) => this.close(e));
    output.on("error", (e) => this.close(e));
    const rl = createInterface({ input });
    rl.on("error", (e) => this.close(e));
    rl.on("line", (line) => this.onLine(line));
    rl.on("close", () => this.close(new Error("app-server connection closed")));
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = 30_000, signal?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(new Error("app-server connection closed"));
    const id = this.nextId++;
    const abort = () => {
      const call = this.pending.get(id);
      if (!call) return;
      this.pending.delete(id);
      clearTimeout(call.timer);
      if (method === "thread/sample") void this.request("thread/sample/cancel", { requestId: id }).catch(() => {});
      call.reject(new Error(`${method}: ${signal?.aborted ? "cancelled" : "timed out"}`));
    };
    const result = new Promise<T>((resolve, reject) => {
      const timer = timeoutMs ? setTimeout(abort, timeoutMs) : undefined;
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method, timer });
      this.write({ id, method, params: params ?? {} });
    });
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    return result.finally(() => signal?.removeEventListener("abort", abort));
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  close(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    this.emit("close", err);
  }

  private write(msg: unknown): void {
    if (this.closed) return;
    try {
      this.output.write(JSON.stringify(msg) + "\n");
    } catch (err) {
      this.close(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private onLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: any;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      this.emit("stray", trimmed);
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(msg.id);
      if (msg.error) {
        p.reject(new RpcError(`${p.method}: ${msg.error.message ?? "error"}`, msg.error.code, msg.error.data));
      } else {
        p.resolve(msg.result);
      }
      return;
    }
    if (msg.id !== undefined && msg.method) {
      void this.handleRequest(msg.id, msg.method, msg.params);
      return;
    }
    if (msg.method) this.emit("notification", msg.method, msg.params);
  }

  private async handleRequest(id: number | string, method: string, params: unknown): Promise<void> {
    if (!this.requestHandler) {
      this.write({ id, error: { code: -32601, message: `Flow does not handle ${method}` } });
      return;
    }
    try {
      const result = await this.requestHandler(method, params);
      this.write({ id, result });
    } catch (e) {
      this.write({ id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } });
    }
  }
}
