import { randomUUID } from "node:crypto";
import type { Agent, AgentEvents, FlowTool } from "./agent.js";
import { JobManager, jobResultMessage } from "./jobs.js";
import type { AgentStatus, ClientMessage, ServerMessage, SessionSnapshot, TimelineItem } from "./protocol.js";

export type AgentFactory = (events: AgentEvents, tools: FlowTool[]) => Agent;

export class Session {
  readonly agent: Agent;
  readonly jobs: JobManager;
  private listeners = new Set<(msg: ServerMessage) => void>();
  private state: SessionSnapshot;
  private timelineIndex = new Map<string, number>();
  private sending = new Map<string, Promise<void>>();
  private mutedJobs = new Set<string>();
  private stoppingTurn: string | null = null;

  constructor(factory: AgentFactory, initialStatus: Pick<AgentStatus, "provider" | "box">) {
    this.state = {
      status: {
        connection: "starting",
        detail: null,
        model: null,
        serviceTier: null,
        effort: null,
        account: null,
        cwd: null,
        models: [],
        ...initialStatus,
      },
      timeline: [],
      jobs: [],
      turn: { active: false, turnId: null, startedAt: null, clientId: null },
      lastTurnDiff: null,
      login: null,
    };

    this.jobs = new JobManager((cmd, cwd, onOut) => this.agent.exec(cmd, cwd, onOut), {
      update: (job) => {
        const i = this.state.jobs.findIndex((j) => j.id === job.id);
        if (i === -1) {
          if (this.stoppingTurn) this.mutedJobs.add(job.id);
          this.state.jobs.push({ ...job });
          this.upsert({ kind: "job", id: `j:${job.id}`, jobId: job.id, at: job.startedAt });
        } else {
          this.state.jobs[i] = { ...job };
        }
        this.emit({ type: "job", job: { ...job } });
      },
      finished: (job) => {
        if (this.mutedJobs.delete(job.id) || job.status === "cancelled" || this.state.status.connection !== "ready") return;
        this.agent.deliver(jobResultMessage(job)).catch((e) => {
          this.upsert(notice(`Couldn't hand job "${job.title}" back to the partner: ${e.message ?? e}`, "warn"));
        });
      },
    });

    this.agent = factory(this.agentEvents(), this.jobs.tools());
  }

  snapshot(): SessionSnapshot {
    return structuredClone(this.state);
  }

  subscribe(fn: (msg: ServerMessage) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async start(): Promise<void> {
    try {
      await this.agent.start();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (this.state.status.connection !== "error") this.setStatus({ connection: "error", detail: msg });
    }
  }

  private async submit(reqId: string, raw: string): Promise<void> {
    const text = raw.trim();
    const id = `u:${reqId}`;
    const index = this.timelineIndex.get(id);
    const prev = index === undefined ? null : this.state.timeline[index];
    if (!text || this.state.status.connection !== "ready") throw new Error("Partner unavailable.");
    if (prev?.kind === "user") {
      if (prev.text !== text) throw new Error("Message ID already used.");
      if (prev.delivery === "sent") return;
      const pending = this.sending.get(id);
      if (pending) return pending;
    }
    const item = { kind: "user" as const, id, text, at: Date.now() };
    this.upsert({ ...item, delivery: "sending" });
    const sent = this.agent.send(text, id);
    this.sending.set(id, sent);
    try {
      await sent;
      this.upsert({ ...item, delivery: "sent" });
    } catch (err) {
      this.upsert({ ...item, delivery: "failed" });
      throw err;
    } finally {
      this.sending.delete(id);
    }
  }

  async handle(msg: ClientMessage, reply: (m: ServerMessage) => void): Promise<void> {
    switch (msg.type) {
      case "send":
        await respond(reply, msg.reqId, () => this.submit(msg.reqId, msg.text));
        return;
      case "interrupt":
        if (!this.state.turn.active) return;
        this.stoppingTurn = this.state.turn.turnId;
        for (const j of this.state.jobs) {
          if (!j.endedAt) this.mutedJobs.add(j.id);
        }
        await this.agent.interrupt().catch((e) => {
          this.stoppingTurn = null;
          this.upsert(notice(`Couldn't stop the turn: ${e.message ?? e}`, "error"));
        });
        return;
      case "login":
        await this.agent.login().catch((e) => this.upsert(notice(`Sign-in failed: ${e.message ?? e}`, "error")));
        return;
      case "typing":
        void this.agent.warm().catch(() => {});
        return;
      case "settings":
        await this.agent.configure(msg.settings).catch((e) => this.upsert(notice(String(e?.message ?? e), "error")));
        return;
      case "job/cancel":
        await this.jobs.cancel(msg.jobId).catch((e) => this.upsert(notice(`Unable to stop the job: ${e.message ?? e}`, "error")));
        return;
      case "fs/search":
        await respond(reply, msg.reqId, () => this.agent.searchFiles(msg.query));
        return;
      case "fs/read":
        await respond(reply, msg.reqId, () => this.agent.readFile(msg.path));
        return;
    }
  }

  private agentEvents(): AgentEvents {
    return {
      status: (patch) => this.setStatus(patch),
      login: (prompt) => {
        this.state.login = prompt;
        this.emit({ type: "login", login: prompt });
      },
      item: (item) => {
        if (item.kind === "agent" || item.kind === "command" || item.kind === "fileChange") {
          item.turnId = this.state.turn.turnId ?? undefined;
        }
        this.upsert(item);
      },
      delta: (id, delta) => {
        const i = this.timelineIndex.get(id);
        if (i === undefined) return;
        const item = this.state.timeline[i];
        if (item.kind === "agent" || item.kind === "reasoning") item.text += delta;
        else if (item.kind === "command") item.output = (item.output + delta).slice(-64_000);
        else return;
        this.emit({ type: "delta", id, delta });
      },
      turnStarted: (turnId, clientId = null) => {
        this.stoppingTurn = null;
        this.state.turn = { active: true, turnId, startedAt: Date.now(), clientId };
        this.state.lastTurnDiff = null;
        this.emit({ type: "diff", diff: null });
        this.emit({ type: "turn", turn: { ...this.state.turn } });
      },
      turnEnded: (turnId, outcome, error) => {
        if (this.state.turn.turnId !== turnId) return;
        this.stoppingTurn = null;
        this.state.turn = { ...this.state.turn, active: false };
        this.emit({ type: "turn", turn: { ...this.state.turn } });
        for (const item of this.state.timeline) {
          if ((item.kind === "command" || item.kind === "fileChange") && item.turnId === turnId && item.status === "running") {
            this.upsert({ ...item, status: "failed" });
          }
          if (item.kind === "agent" && item.turnId === turnId && item.streaming) {
            item.streaming = false;
            this.emit({ type: "item", item: { ...item } });
          }
        }
        if (outcome === "failed") this.upsert(notice(error ?? "The turn failed.", "error"));
        if (outcome === "interrupted") this.upsert(notice(this.mutedJobs.size ? "Turn stopped. Existing jobs can finish without restarting Flow." : "Stopped.", "info"));
      },
      diff: (diff) => {
        this.state.lastTurnDiff = diff;
        this.emit({ type: "diff", diff });
      },
    };
  }

  private setStatus(patch: Partial<AgentStatus>): void {
    this.state.status = { ...this.state.status, ...patch };
    this.emit({ type: "status", status: { ...this.state.status } });
  }

  private upsert(item: TimelineItem): void {
    if (item.kind === "command") item.output = item.output.slice(-64_000);
    const i = this.timelineIndex.get(item.id);
    if (i === undefined) {
      this.timelineIndex.set(item.id, this.state.timeline.length);
      this.state.timeline.push(item);
    } else {
      const prev = this.state.timeline[i];
      if (item.kind === "agent" && prev.kind === "agent" && !item.text) item.text = prev.text;
      if (item.kind === "reasoning" && prev.kind === "reasoning" && !item.text) item.text = prev.text;
      if (item.kind === "command" && prev.kind === "command" && !item.output) item.output = prev.output;
      this.state.timeline[i] = item;
    }
    this.emit({ type: "item", item: structuredClone(item) });
  }

  private emit(msg: ServerMessage): void {
    for (const fn of this.listeners) fn(msg);
  }
}

function notice(text: string, tone: "info" | "warn" | "error"): TimelineItem {
  return { kind: "notice", id: `n:${randomUUID()}`, text, tone, at: Date.now() };
}

async function respond(reply: (m: ServerMessage) => void, reqId: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    reply({ type: "result", reqId, ok: true, data: await fn() });
  } catch (e) {
    reply({ type: "result", reqId, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}
