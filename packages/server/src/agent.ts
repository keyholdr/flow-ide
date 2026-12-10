import type { AgentStatus, FileChange, LoginPrompt, TimelineItem } from "./protocol.js";

/** A tool the partner can call that Flow itself implements (e.g. background jobs). */
export interface FlowTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: any) => Promise<unknown>;
}

/** Callbacks the agent uses to report what is happening. */
export interface AgentEvents {
  status(patch: Partial<AgentStatus>): void;
  login(prompt: LoginPrompt | null): void;
  item(item: TimelineItem): void;
  delta(id: string, delta: string): void;
  turnStarted(turnId: string): void;
  turnEnded(turnId: string, outcome: "completed" | "interrupted" | "failed", error?: string): void;
  diff(diff: string): void;
}

export interface ExecHandle {
  done: Promise<number>;
  cancel(): void;
}

/** One partner, one thread. Implementations: CodexAgent (real) and MockAgent (offline UI work). */
export interface Agent {
  start(): Promise<void>;
  /** A message from the user. Starts a turn, or steers the running one so the user is never queued. */
  send(text: string, clientId: string): Promise<void>;
  /** Text from Flow itself (a finished job, for instance) that the partner should see. */
  deliver(text: string): Promise<void>;
  interrupt(): Promise<void>;
  login(): Promise<void>;
  searchFiles(query: string): Promise<string[]>;
  readFile(path: string): Promise<string>;
  /** Run a command on the box with streamed output. Used for background jobs. */
  exec(command: string, cwd: string | null, onOutput: (chunk: string) => void): ExecHandle;
  stop(): void;
}

export const PARTNER_INSTRUCTIONS = `You are Flow, the user's single pair-programming partner. The user is in a flow state, working on one problem with you. Your job is to keep them on that problem.

Responsiveness
- Reply fast. Your first sentence should acknowledge or answer, so the user is never staring at nothing.
- If something will take a while, say what you're doing in one line, then do it.

Background work (very important)
- Anything that might take longer than about 10 seconds (test suites, builds, installs, dev servers, long scripts, benchmarks) must go through the start_job tool, never the shell. start_job returns immediately.
- After starting a job, keep working on something that doesn't depend on it, or end your turn with a short note. Do not poll job_status in a loop. The result arrives automatically as a <flow_job_result> message.
- While a job runs, give the user something useful to look at: the file or function involved, what you expect to happen, or a question that moves the problem forward.

Keep the user in the loop
- Before editing, say in one line what you'll change and why. After editing, summarize what changed per file in a sentence or two.
- Prefer small, reviewable edits over sweeping rewrites.

Calm
- Be concise. No filler, no hype, no long preambles.
- Stay on the one problem. Don't spin up sub-agents or parallel work streams.`;

export type { FileChange };
