import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { readLocalFile } from "./box.js";
import { join, relative } from "node:path";
import type { Agent, AgentEvents, ExecHandle, FlowTool } from "./agent.js";
import type { AgentSettings, AgentStatus } from "./protocol.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class MockAgent implements Agent {
  private turn: string | null = null;
  private queue: string[] = [];
  private children = new Set<ReturnType<typeof spawn>>();

  constructor(
    private ev: AgentEvents,
    private tools: FlowTool[],
    private dir: string,
  ) {}

  async start(): Promise<void> {
    this.ev.status({ connection: "starting", detail: "Starting mock partner…", provider: "mock", box: "local (mock)" });
    await sleep(200);
    this.ev.status({
      connection: "ready",
      detail: null,
      model: "mock-instant",
      models: [
        { id: "mock-instant", name: "Mock Instant", description: "", tiers: [{ id: "ultrafast", name: "Ultrafast" }, { id: "fast", name: "Fast" }], efforts: ["low", "medium", "high"], defaultEffort: "low" },
        { id: "mock-deep", name: "Mock Deep", description: "", tiers: [{ id: "fast", name: "Fast" }], efforts: ["medium", "high", "xhigh"], defaultEffort: "high" },
      ],
      serviceTier: "ultrafast",
      effort: "low",
      account: "offline",
      cwd: this.dir,
    });
  }

  async login(): Promise<void> {}

  async warm(): Promise<void> {}

  async configure(settings: AgentSettings): Promise<void> {
    const patch: Partial<AgentStatus> = {};
    if (settings.model !== undefined) patch.model = settings.model;
    if (settings.tier !== undefined) patch.serviceTier = settings.tier;
    if (settings.effort !== undefined) patch.effort = settings.effort;
    this.ev.status(patch);
  }

  async send(text: string, clientId: string): Promise<void> {
    if (this.turn) {
      this.queue.push(`Noted, folding that in: "${text}".`);
      return;
    }
    void this.runTurn(text, clientId);
  }

  async deliver(text: string): Promise<void> {
    const name = /job_id="([^"]*)"/.exec(text)?.[1] ?? "Job";
    const status = /status="(\w+)"/.exec(text)?.[1];
    const result = `**${name}** finished with status ${status}.`;
    if (this.turn) this.queue.push(result);
    else void this.runTurn(null, null, result);
  }

  async interrupt(): Promise<void> {
    if (this.turn) {
      const t = this.turn;
      this.turn = null;
      this.queue = [];
      this.ev.turnEnded(t, "interrupted");
    }
  }

  private async runTurn(text: string | null, clientId: string | null, result?: string) {
    const turnId = `t:${randomUUID()}`;
    this.turn = turnId;
    this.ev.turnStarted(turnId, clientId);
    const say = async (s: string) => {
      if (this.turn !== turnId) return;
      const id = `a:${randomUUID()}`;
      this.ev.item({ kind: "agent", id, text: "", streaming: true, at: Date.now() });
      for (const word of s.split(/(?<=\s)/)) {
        if (this.turn !== turnId) return;
        this.ev.delta(id, word);
        await sleep(12);
      }
      if (this.turn !== turnId) return;
      this.ev.item({ kind: "agent", id, text: s, streaming: false, at: Date.now() });
    };

    await sleep(120);
    if (this.turn !== turnId) return;
    if (result) {
      await say(result);
    } else if (text) {
      const lower = text.toLowerCase();
      if (/\b(tests?|build|ci)\b/.test(lower)) {
        await say("Starting the test suite in the background so we don't sit and wait.");
        if (this.turn !== turnId) return;
        const startJob = this.tools.find((t) => t.name === "start_job")!;
        await startJob.handler({
          title: "unit tests",
          command: 'for i in 1 2 3 4; do echo "suite $i/4 ok"; sleep 1; done; echo "4 passed"',
        });
        await say(
          "While that runs: the code under test is `parseConfig()` in `src/config.ts`. It's worth a skim, since the edge case we're chasing is the empty-file branch near the top.",
        );
      } else if (/\b(fix|edit|change|rename|add)\b/.test(lower)) {
        await say("I'll make a small change to `src/greet.ts`: trim the name before greeting, so stray whitespace doesn't leak into the output.");
        if (this.turn !== turnId) return;
        const diff = [
          "--- a/src/greet.ts",
          "+++ b/src/greet.ts",
          "@@ -1,3 +1,3 @@",
          " export function greet(name: string) {",
          "-  return `Hello, ${name}!`;",
          "+  return `Hello, ${name.trim()}!`;",
          " }",
        ].join("\n");
        const id = `f:${randomUUID()}`;
        this.ev.item({ kind: "fileChange", id, changes: [{ path: "src/greet.ts", kind: "update", diff }], status: "running", at: Date.now() });
        await sleep(150);
        if (this.turn !== turnId) return;
        this.ev.item({ kind: "fileChange", id, changes: [{ path: "src/greet.ts", kind: "update", diff }], status: "completed", at: Date.now() });
        this.ev.diff(diff);
        await say("Done. One line in `src/greet.ts`: `name` is trimmed before it's interpolated. Nothing else changed.");
      } else {
        await say(`Got it. (Mock partner: try asking me to "run the tests" or "fix the greeting" to see background jobs and diffs.)`);
      }
    }
    while (this.queue.length && this.turn === turnId) {
      const next = this.queue.shift()!;
      await say(next);
    }
    if (this.turn === turnId) {
      this.turn = null;
      this.ev.turnEnded(turnId, "completed");
    }
  }

  async searchFiles(query: string): Promise<string[]> {
    const out: string[] = [];
    const q = query.toLowerCase();
    const walk = async (d: string, depth: number) => {
      if (depth > 6 || out.length > 200) return;
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "dist") continue;
        const p = join(d, e.name);
        if (e.isDirectory()) await walk(p, depth + 1);
        else if (e.isFile() && relative(this.dir, p).toLowerCase().includes(q)) out.push(relative(this.dir, p));
      }
    };
    await walk(this.dir, 0);
    return out.sort((a, b) => a.length - b.length).slice(0, 50);
  }

  async readFile(path: string): Promise<string> {
    return readLocalFile(this.dir, path);
  }

  exec(command: string, cwd: string | null, onOutput: (chunk: string) => void): ExecHandle {
    const child = spawn("bash", ["-lc", command], { cwd: cwd ?? this.dir });
    child.stdout.on("data", (d) => onOutput(d.toString()));
    child.stderr.on("data", (d) => onOutput(d.toString()));
    this.children.add(child);
    const done = new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve(code ?? 1));
    }).finally(() => this.children.delete(child));
    return { done, cancel: async () => {
      if (!child.kill("SIGTERM")) throw new Error("The process has already exited.");
    } };
  }

  stop(): void {
    for (const child of this.children) child.kill("SIGTERM");
  }
}
