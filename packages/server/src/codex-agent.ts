import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import type { Agent, AgentEvents, ExecHandle, FlowTool } from "./agent.js";
import { PARTNER_INSTRUCTIONS } from "./agent.js";
import type { Box } from "./box.js";
import type { AgentSettings, FileChange, ModelOption, TimelineItem } from "./protocol.js";
import { RpcClient, RpcError } from "./rpc.js";

export interface CodexOptions {
  box: Box;
  model?: string;
  tier: string;
  effort?: string;
  sandbox: "read-only" | "workspace-write" | "danger-full-access";
  tools: FlowTool[];
}

const VERSION = "0.1.0";
const WARM_TTL_MS = 4 * 60 * 1000;

export class CodexAgent implements Agent {
  private rpc: RpcClient | null = null;
  private proc: ChildProcess | null = null;
  private threadId: string | null = null;
  private activeTurnId: string | null = null;
  private cwd: string | null = null;
  private execs = new Map<string, (chunk: string) => void>();
  private execCounter = 0;
  private knownClientIds = new Set<string>();
  private stderrTail: string[] = [];
  private lastActivity = 0;
  private warming = false;
  private threadParams: Record<string, unknown> = {};

  constructor(
    private opts: CodexOptions,
    private ev: AgentEvents,
  ) {}

  async start(): Promise<void> {
    const box = this.opts.box;
    this.ev.status({ connection: "starting", detail: `Preparing ${box.label}…`, provider: "codex", box: box.label });
    const cwd = await box.prepare((line) => this.ev.status({ detail: line }));
    this.cwd = cwd;
    this.ev.status({ cwd, detail: "Starting codex app-server…" });

    const proc = box.spawnAppServer(cwd);
    this.proc = proc;
    proc.stderr?.on("data", (d: Buffer) => {
      for (const line of d.toString().split("\n")) {
        if (line.trim()) this.stderrTail.push(line);
      }
      this.stderrTail = this.stderrTail.slice(-20);
    });
    const rpc = new RpcClient(proc.stdout!, proc.stdin!);
    this.rpc = rpc;
    rpc.on("notification", (method: string, params: any) => this.onNotification(method, params));
    rpc.on("close", () => {
      const tail = this.stderrTail.slice(-5).join("\n");
      this.ev.status({ connection: "error", detail: `codex app-server exited${tail ? `:\n${tail}` : ""}` });
    });
    rpc.requestHandler = (method, params) => this.onServerRequest(method, params);

    await rpc.request("initialize", {
      clientInfo: { name: "flow_ide", title: "Flow IDE", version: VERSION },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    rpc.notify("initialized");

    const acct: any = await rpc.request("account/read", { refreshToken: true });
    if (!acct.account && acct.requiresOpenaiAuth) {
      this.ev.status({ connection: "needs-login", detail: "Sign in with your ChatGPT plan to start." });
      return;
    }
    await this.afterAuth(acct.account);
  }

  async login(): Promise<void> {
    const rpc = this.requireRpc();
    const res: any = await rpc.request("account/login/start", { type: "chatgptDeviceCode" });
    if (res.type === "chatgptDeviceCode") {
      this.ev.login({ verificationUrl: res.verificationUrl, userCode: res.userCode });
    }
  }

  private async afterAuth(account: any): Promise<void> {
    const rpc = this.requireRpc();
    const accountLabel = account?.type === "chatgpt" ? `${account.email ?? "ChatGPT"} (${account.planType})` : account?.type ?? null;
    this.ev.status({ account: accountLabel, detail: "Choosing model…" });

    const { model, tier, effort } = await this.chooseModel();
    this.threadParams = {
      model,
      serviceTier: tier,
      cwd: this.cwd,
      approvalPolicy: "never",
      sandbox: this.opts.sandbox,
      developerInstructions: PARTNER_INSTRUCTIONS,
      serviceName: "flow_ide",
      dynamicTools: this.opts.tools.map((t) => ({
        type: "function",
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
    };
    const res: any = await rpc.request("thread/start", this.threadParams);
    this.threadId = res.thread.id;
    void this.warm("start");
    this.ev.status({
      connection: "ready",
      detail: null,
      model: res.model ?? model,
      serviceTier: res.serviceTier ?? tier,
      effort: effort ?? null,
    });
  }

  private catalog: any[] = [];
  private current: { model: string | undefined; tier: string | null; effort: string | null } = { model: undefined, tier: null, effort: null };

  private async chooseModel(): Promise<{ model: string | undefined; tier: string | null; effort: string | undefined }> {
    const rpc = this.requireRpc();
    try {
      const res: any = await rpc.request("model/list", { limit: 100 });
      this.catalog = res.data ?? res.models ?? res.items ?? [];
    } catch {
    }
    const want = this.opts.tier.toLowerCase().replace(/[^a-z]/g, "");
    const offers = (m: any) => (m.serviceTiers ?? []).some((t: any) => [t.id, t.name].some((x: string) => x.toLowerCase().replace(/[^a-z]/g, "") === want));
    const model = this.opts.model
      ? this.findModel(this.opts.model)
      : this.catalog.find((m) => m.isDefault && offers(m)) ?? this.catalog.find((m) => !m.hidden && offers(m)) ?? this.catalog.find((m) => m.isDefault);
    const modelId: string | undefined = this.opts.model ?? model?.model ?? model?.id;
    const tier = this.resolveTier(model, this.opts.tier, true);
    this.current = { model: modelId, tier, effort: this.opts.effort ?? null };
    this.ev.status({ models: this.modelOptions() });
    return { model: modelId, tier, effort: this.opts.effort };
  }

  private findModel(id: string | undefined): any {
    return this.catalog.find((m) => m.id === id || m.model === id);
  }

  private resolveTier(model: any, wanted: string, announce: boolean): string | null {
    const want = wanted.toLowerCase().replace(/[^a-z]/g, "");
    if (want === "default" || want === "standard" || want === "") return null;
    const tiers: { id: string; name: string }[] = model?.serviceTiers ?? [];
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
    const match = (w: string) => tiers.find((t) => norm(t.id) === w || norm(t.name) === w);
    const picked = match(want) ?? (want === "ultrafast" ? match("fast") : undefined);
    const name = model?.displayName ?? model?.model ?? "This model";
    if (picked) {
      if (announce && norm(picked.id) !== want && norm(picked.name) !== want) this.ev.item(notice(`${wanted} isn't offered for ${name}; using ${picked.name}.`, "warn"));
      return picked.id;
    }
    if (!model && this.catalog.length === 0) return want;
    if (announce) this.ev.item(notice(`${name} has no ${wanted} tier; using standard speed.`, "warn"));
    return null;
  }

  private modelOptions(): ModelOption[] {
    return this.catalog
      .filter((m) => !m.hidden)
      .map((m) => ({
        id: m.model ?? m.id,
        name: m.displayName ?? m.model ?? m.id,
        description: m.description ?? "",
        tiers: (m.serviceTiers ?? []).map((t: any) => ({ id: t.id, name: t.name })),
        efforts: (m.supportedReasoningEfforts ?? []).map((e: any) => e.reasoningEffort),
        defaultEffort: m.defaultReasoningEffort ?? null,
      }));
  }

  async configure(settings: AgentSettings): Promise<void> {
    const next = { ...this.current };
    if (settings.model !== undefined && settings.model !== next.model) {
      next.model = settings.model;
      const m = this.findModel(settings.model);
      const prevTier = this.findModel(this.current.model)?.serviceTiers?.find((t: any) => t.id === this.current.tier);
      next.tier = prevTier ? this.resolveTier(m, prevTier.name, false) ?? this.resolveTier(m, prevTier.id, false) : null;
      if (next.effort && m?.supportedReasoningEfforts && !m.supportedReasoningEfforts.some((e: any) => e.reasoningEffort === next.effort)) next.effort = null;
    }
    if (settings.tier !== undefined) next.tier = settings.tier;
    if (settings.effort !== undefined) next.effort = settings.effort;
    this.current = next;
    this.ev.status({ model: next.model ?? null, serviceTier: next.tier, effort: next.effort });
  }

  async send(text: string, clientId: string): Promise<void> {
    await this.input(text, clientId);
  }

  async deliver(text: string): Promise<void> {
    await this.input(text, `flow:${randomUUID()}`);
  }

  private async input(text: string, clientId: string): Promise<void> {
    const rpc = this.requireRpc();
    if (!this.threadId) throw new Error("The partner isn't ready yet.");
    this.knownClientIds.add(clientId);
    const input = [{ type: "text", text, text_elements: [] }];
    if (this.activeTurnId) {
      try {
        await rpc.request("turn/steer", {
          threadId: this.threadId,
          input,
          expectedTurnId: this.activeTurnId,
          clientUserMessageId: clientId,
        });
        return;
      } catch (e) {
        // The turn finished between our check and the request: start a fresh one.
        if (!(e instanceof RpcError)) throw e;
      }
    }
    const res: any = await rpc.request("turn/start", {
      threadId: this.threadId,
      input,
      clientUserMessageId: clientId,
      model: this.current.model ?? null,
      serviceTier: this.current.tier,
      effort: this.current.effort,
    });
    if (res?.turn?.id && res.turn.status === "inProgress") this.activeTurnId = res.turn.id;
    this.lastActivity = Date.now();
  }

  async warm(reason: "start" | "typing"): Promise<void> {
    if (!this.rpc || !this.threadId || this.activeTurnId || this.warming) return;
    if (reason === "typing" && Date.now() - this.lastActivity < WARM_TTL_MS) return;
    this.warming = true;
    this.lastActivity = Date.now();
    try {
      const rpc = this.rpc;
      const fork: any = await rpc
        .request("thread/fork", { threadId: this.threadId, experimentalPredictionMode: true, ephemeral: true, excludeTurns: true })
        .catch(() => rpc.request("thread/start", { ...this.threadParams, model: this.current.model, ephemeral: true }));
      const efforts: any[] = this.findModel(this.current.model)?.supportedReasoningEfforts ?? [];
      await rpc.request("turn/start", {
        threadId: fork.thread.id,
        input: [{ type: "text", text: "Reply with only: ok", text_elements: [] }],
        effort: efforts[0]?.reasoningEffort ?? this.current.effort,
      });
    } catch {
    } finally {
      this.warming = false;
    }
  }

  async interrupt(): Promise<void> {
    if (!this.rpc || !this.threadId || !this.activeTurnId) return;
    await this.rpc.request("turn/interrupt", { threadId: this.threadId, turnId: this.activeTurnId });
  }

  async searchFiles(query: string): Promise<string[]> {
    const rpc = this.requireRpc();
    const res: any = await rpc.request("fuzzyFileSearch", { query, roots: [this.cwd], cancellationToken: null });
    return (res.files ?? []).slice(0, 50).map((f: any) => f.path);
  }

  async readFile(path: string): Promise<string> {
    const rpc = this.requireRpc();
    const abs = path.startsWith("/") ? path : `${this.cwd}/${path}`;
    const res: any = await rpc.request("fs/readFile", { path: abs });
    const buf = Buffer.from(res.dataBase64 ?? "", "base64");
    if (buf.includes(0)) return "(binary file)";
    return buf.subarray(0, 1_000_000).toString("utf8");
  }

  exec(command: string, cwd: string | null, onOutput: (chunk: string) => void): ExecHandle {
    const rpc = this.requireRpc();
    const processId = `flow-job-${++this.execCounter}`;
    this.execs.set(processId, onOutput);
    const done = rpc
      .request<any>("command/exec", {
        command: ["bash", "-lc", command],
        processId,
        streamStdoutStderr: true,
        disableTimeout: true,
        disableOutputCap: true,
        cwd: cwd ?? this.cwd,
      })
      .then((r) => {
        if (r.stdout) onOutput(r.stdout);
        if (r.stderr) onOutput(r.stderr);
        return r.exitCode as number;
      })
      .finally(() => this.execs.delete(processId));
    return {
      done,
      cancel: () => {
        void rpc.request("command/exec/terminate", { processId }).catch(() => {});
      },
    };
  }

  stop(): void {
    this.proc?.kill();
  }

  private requireRpc(): RpcClient {
    if (!this.rpc) throw new Error("codex app-server is not running");
    return this.rpc;
  }

  private async onServerRequest(method: string, params: any): Promise<unknown> {
    if (method === "item/tool/call") {
      const tool = this.opts.tools.find((t) => t.name === params.tool);
      if (!tool) return { contentItems: [{ type: "inputText", text: `Unknown tool ${params.tool}` }], success: false };
      try {
        const out = await tool.handler(params.arguments ?? {});
        return { contentItems: [{ type: "inputText", text: typeof out === "string" ? out : JSON.stringify(out) }], success: true };
      } catch (e) {
        return { contentItems: [{ type: "inputText", text: e instanceof Error ? e.message : String(e) }], success: false };
      }
    }
    if (method === "account/chatgptAuthTokens/refresh") throw new Error("Flow uses managed ChatGPT auth");
    throw new Error(`Flow does not handle ${method}`);
  }

  private onNotification(method: string, p: any): void {
    if (p?.threadId && this.threadId && p.threadId !== this.threadId) return;
    switch (method) {
      case "account/login/completed":
        if (p.success) {
          this.ev.login(null);
          void this.rpc!
            .request<any>("account/read", {})
            .then((a) => this.afterAuth(a.account))
            .catch((e) => this.ev.status({ connection: "error", detail: String(e?.message ?? e) }));
        } else {
          this.ev.login(null);
          this.ev.item(notice(`Sign-in failed: ${p.error ?? "unknown error"}`, "error"));
        }
        return;
      case "turn/started":
        this.activeTurnId = p.turn.id;
        this.ev.turnStarted(p.turn.id);
        return;
      case "turn/completed": {
        this.lastActivity = Date.now();
        if (this.activeTurnId === p.turn.id) this.activeTurnId = null;
        const status = p.turn.status === "inProgress" ? "completed" : p.turn.status;
        this.ev.turnEnded(p.turn.id, status, p.turn.error?.message);
        return;
      }
      case "turn/diff/updated":
        this.ev.diff(p.diff);
        return;
      case "item/started":
      case "item/completed": {
        const item = mapItem(p.item, method === "item/completed");
        if (!item) return;
        if (item.kind === "user") {
          const clientId: string | null = p.item.clientId ?? null;
          if (clientId && (this.knownClientIds.has(clientId) || clientId.startsWith("flow:"))) return;
        }
        this.ev.item(item);
        return;
      }
      case "item/agentMessage/delta":
      case "item/reasoning/summaryTextDelta":
      case "item/commandExecution/outputDelta":
        this.ev.delta(p.itemId, p.delta);
        return;
      case "command/exec/outputDelta": {
        const cb = this.execs.get(p.processId);
        if (cb) cb(Buffer.from(p.deltaBase64, "base64").toString("utf8"));
        return;
      }
      case "error":
        if (!p.willRetry) this.ev.item(notice(p.error?.message ?? "The partner hit an error.", "error"));
        return;
      case "warning":
      case "configWarning":
        if (p?.message) this.ev.item(notice(p.message, "warn"));
        return;
      case "thread/tokenUsage/updated":
      default:
        return;
    }
  }
}

function notice(text: string, tone: "info" | "warn" | "error"): TimelineItem {
  return { kind: "notice", id: `n:${randomUUID()}`, text, tone, at: Date.now() };
}

function mapItem(it: any, completed: boolean): TimelineItem | null {
  const at = it.startedAtMs ?? Date.now();
  switch (it.type) {
    case "userMessage": {
      const text = (it.content ?? [])
        .filter((c: any) => c.type === "text")
        .map((c: any) => c.text)
        .join("\n");
      return { kind: "user", id: it.id, text, at };
    }
    case "agentMessage":
      return { kind: "agent", id: it.id, text: it.text ?? "", streaming: !completed, at };
    case "reasoning":
      return { kind: "reasoning", id: it.id, text: (it.summary ?? []).join("\n\n"), at };
    case "commandExecution":
      return {
        kind: "command",
        id: it.id,
        command: it.command,
        status: it.status === "inProgress" ? "running" : it.status === "completed" && (it.exitCode ?? 0) === 0 ? "completed" : completed ? "failed" : "running",
        output: it.aggregatedOutput ?? "",
        exitCode: it.exitCode ?? null,
        durationMs: it.durationMs ?? null,
        at,
      };
    case "fileChange":
      return {
        kind: "fileChange",
        id: it.id,
        changes: (it.changes ?? []).map(
          (c: any): FileChange => ({ path: c.path, kind: c.kind?.type ?? "update", diff: c.diff ?? "" }),
        ),
        status: it.status === "inProgress" ? "running" : it.status === "completed" ? "completed" : completed ? "failed" : "running",
        at,
      };
    default:
      return null;
  }
}
