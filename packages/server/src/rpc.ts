import { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";

/**
 * Minimal client for the Codex app-server protocol: JSON-RPC 2.0 shaped messages,
 * one JSON object per line, without the "jsonrpc" field.
 */
export type RequestHandler = (method: string, params: unknown) => Promise<unknown>;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  method: string;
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
    const rl = createInterface({ input });
    rl.on("line", (line) => this.onLine(line));
    rl.on("close", () => this.close(new Error("app-server connection closed")));
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new Error("app-server connection closed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
      this.write({ id, method, params: params ?? {} });
    });
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  close(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.emit("close", err);
  }

  private write(msg: unknown): void {
    this.output.write(JSON.stringify(msg) + "\n");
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
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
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
