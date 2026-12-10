// Messages exchanged between the Flow server and the web UI over a WebSocket.
// This file is imported (type-only) by packages/web, so keep it free of runtime code.

export type ConnectionState = "starting" | "needs-login" | "ready" | "error";

export interface AgentStatus {
  connection: ConnectionState;
  /** Human-readable detail for the current state ("Installing codex on box…"). */
  detail: string | null;
  provider: string;
  model: string | null;
  serviceTier: string | null;
  effort: string | null;
  account: string | null;
  box: string;
  cwd: string | null;
}

export type TimelineItem =
  | { kind: "user"; id: string; text: string; at: number }
  | { kind: "agent"; id: string; text: string; streaming: boolean; at: number }
  | { kind: "reasoning"; id: string; text: string; at: number }
  | {
      kind: "command";
      id: string;
      command: string;
      status: "running" | "completed" | "failed";
      output: string;
      exitCode: number | null;
      durationMs: number | null;
      at: number;
    }
  | { kind: "fileChange"; id: string; changes: FileChange[]; status: "running" | "completed" | "failed"; at: number }
  | { kind: "job"; id: string; jobId: string; at: number }
  | { kind: "notice"; id: string; text: string; tone: "info" | "warn" | "error"; at: number };

export interface FileChange {
  path: string;
  kind: "add" | "delete" | "update";
  diff: string;
}

export type JobStatus = "running" | "succeeded" | "failed" | "cancelled";

export interface Job {
  id: string;
  title: string;
  command: string;
  cwd: string | null;
  status: JobStatus;
  exitCode: number | null;
  startedAt: number;
  endedAt: number | null;
  /** Last part of the combined output (the server keeps a bounded tail). */
  tail: string;
}

export interface TurnState {
  active: boolean;
  turnId: string | null;
  startedAt: number | null;
  /** Milliseconds from the user's message to the first visible sign of the partner. */
  firstResponseMs: number | null;
}

export interface SessionSnapshot {
  status: AgentStatus;
  timeline: TimelineItem[];
  jobs: Job[];
  turn: TurnState;
  /** Unified diff of everything changed in the latest turn, if any. */
  lastTurnDiff: string | null;
  login: LoginPrompt | null;
}

export interface LoginPrompt {
  verificationUrl: string;
  userCode: string;
}

export type ServerMessage =
  | { type: "snapshot"; snapshot: SessionSnapshot }
  | { type: "status"; status: AgentStatus }
  | { type: "item"; item: TimelineItem }
  | { type: "delta"; id: string; delta: string }
  | { type: "turn"; turn: TurnState }
  | { type: "job"; job: Job }
  | { type: "diff"; diff: string | null }
  | { type: "login"; login: LoginPrompt | null }
  | { type: "result"; reqId: string; ok: boolean; data?: unknown; error?: string };

export type ClientMessage =
  | { type: "send"; text: string }
  | { type: "interrupt" }
  | { type: "login" }
  | { type: "job/cancel"; jobId: string }
  | { type: "fs/search"; reqId: string; query: string }
  | { type: "fs/read"; reqId: string; path: string };
