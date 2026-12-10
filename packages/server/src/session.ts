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
  private pending: { at: number; ack: number | null; event: number | null } | null = null;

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
      turn: { active: false, turnId: null, startedAt: null, firstResponseMs: null, latency: null },
      lastTurnDiff: null,
      login: null,
    };

    this.jobs = new JobManager((cmd, cwd, onOut) => this.agent.exec(cmd, cwd, onOut), {
      update: (job) => {
        const i = this.state.jobs.findIndex((j) => j.id === job.id);
        if (i === -1) {
          this.state.jobs.push({ ...job });
          this.upsert({ kind: "job", id: `j:${job.id}`, jobId: job.id, at: job.startedAt });
        } else {
          this.state.jobs[i] = { ...job };
        }
        this.emit({ type: "job", job: { ...job } });
      },
      finished: (job) => {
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
      this.setStatus({ connection: "error", detail: msg });
    }
  }

  async handle(msg: ClientMessage, reply: (m: ServerMessage) => void): Promise<void> {
    switch (msg.type) {
      case "send": {
        const text = msg.text.trim();
        if (!text) return;
        const clientId = `u:${randomUUID()}`;
        this.upsert({ kind: "user", id: clientId, text, at: Date.now() });
        const pending = { at: Date.now(), ack: null as number | null, event: null as number | null };
        this.pending = pending;
        try {
          await this.agent.send(text, clientId);
          pending.ack = Date.now() - pending.at;
        } catch (e) {
          this.pending = null;
          this.upsert(notice(e instanceof Error ? e.message : String(e), "error"));
        }
        return;
      }
      case "interrupt":
        await this.agent.interrupt().catch(() => {});
        return;
      case "login":
        await this.agent.login().catch((e) => this.upsert(notice(`Sign-in failed: ${e.message ?? e}`, "error")));
        return;
      case "typing":
        void this.agent.warm("typing").catch(() => {});
        return;
      case "settings":
        await this.agent.configure(msg.settings).catch((e) => this.upsert(notice(String(e?.message ?? e), "error")));
        return;
      case "job/cancel":
        this.jobs.cancel(msg.jobId);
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
        if (item.kind !== "user") this.markEvent();
        if (item.kind === "agent" && item.text) this.markFirstWord();
        this.upsert(item);
      },
      delta: (id, delta) => {
        const i = this.timelineIndex.get(id);
        if (i === undefined) return;
        const item = this.state.timeline[i];
        if (item.kind === "agent" || item.kind === "reasoning") item.text += delta;
        else if (item.kind === "command") item.output += delta;
        else return;
        this.markEvent();
        if (item.kind === "agent" && delta.trim()) this.markFirstWord();
        this.emit({ type: "delta", id, delta });
      },
      turnStarted: (turnId) => {
        this.state.turn = { active: true, turnId, startedAt: Date.now(), firstResponseMs: this.state.turn.firstResponseMs, latency: this.state.turn.latency };
        this.state.lastTurnDiff = null;
        this.emit({ type: "diff", diff: null });
        this.emit({ type: "turn", turn: { ...this.state.turn } });
      },
      turnEnded: (turnId, outcome, error) => {
        if (this.pending && this.pending.event !== null) this.markFirstWord();
        else this.pending = null;
        if (this.state.turn.turnId === turnId) {
          this.state.turn = { ...this.state.turn, active: false };
          this.emit({ type: "turn", turn: { ...this.state.turn } });
        }
        for (const item of this.state.timeline) {
          if (item.kind === "agent" && item.streaming) {
            item.streaming = false;
            this.emit({ type: "item", item: { ...item } });
          }
        }
        if (outcome === "failed") this.upsert(notice(error ?? "The turn failed.", "error"));
        if (outcome === "interrupted") this.upsert(notice("Stopped.", "info"));
      },
      diff: (diff) => {
        this.state.lastTurnDiff = diff;
        this.emit({ type: "diff", diff });
      },
    };
  }

  private markEvent(): void {
    if (this.pending && this.pending.event === null) this.pending.event = Date.now() - this.pending.at;
  }

  private markFirstWord(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    const firstWordMs = Date.now() - p.at;
    this.state.turn.firstResponseMs = firstWordMs;
    this.state.turn.latency = { ackMs: p.ack, firstEventMs: p.event, firstWordMs };
    this.emit({ type: "turn", turn: { ...this.state.turn } });
  }

  private setStatus(patch: Partial<AgentStatus>): void {
    this.state.status = { ...this.state.status, ...patch };
    this.emit({ type: "status", status: { ...this.state.status } });
  }

  private upsert(item: TimelineItem): void {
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
