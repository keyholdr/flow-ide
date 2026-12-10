import type { ExecHandle, FlowTool } from "./agent.js";
import type { Job } from "./protocol.js";

const TAIL_LIMIT = 16_000;

export type Executor = (command: string, cwd: string | null, onOutput: (chunk: string) => void) => ExecHandle;

export interface JobEvents {
  update(job: Job): void;
  finished(job: Job): void;
}

/**
 * Background work that runs on the box while the conversation continues.
 * This is Flow's version of async tool calling: start_job answers right away,
 * and the outcome is delivered into the thread when it's ready.
 */
export class JobManager {
  private jobs = new Map<string, Job>();
  private handles = new Map<string, ExecHandle>();
  private counter = 0;
  /** Throttle UI updates for chatty jobs. */
  private pendingUpdate = new Map<string, NodeJS.Timeout>();

  constructor(
    private exec: Executor,
    private ev: JobEvents,
  ) {}

  list(): Job[] {
    return [...this.jobs.values()];
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  start(command: string, title: string, cwd: string | null = null): Job {
    const id = `job-${++this.counter}`;
    const job: Job = {
      id,
      title: title || command.slice(0, 60),
      command,
      cwd,
      status: "running",
      exitCode: null,
      startedAt: Date.now(),
      endedAt: null,
      tail: "",
    };
    this.jobs.set(id, job);
    this.ev.update(job);

    const handle = this.exec(command, cwd, (chunk) => {
      job.tail = (job.tail + chunk).slice(-TAIL_LIMIT);
      this.scheduleUpdate(job);
    });
    this.handles.set(id, handle);
    handle.done
      .then((code) => this.finish(job, code === 0 ? "succeeded" : "failed", code))
      .catch((e) => {
        job.tail += `\n[flow] ${e instanceof Error ? e.message : String(e)}`;
        this.finish(job, "failed", null);
      });
    return job;
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    const handle = this.handles.get(id);
    if (!job || !handle || job.status !== "running") return false;
    job.status = "cancelled";
    handle.cancel();
    return true;
  }

  private finish(job: Job, status: Job["status"], code: number | null): void {
    if (job.endedAt) return;
    if (job.status !== "cancelled") job.status = status;
    job.exitCode = code;
    job.endedAt = Date.now();
    this.handles.delete(job.id);
    const t = this.pendingUpdate.get(job.id);
    if (t) clearTimeout(t);
    this.pendingUpdate.delete(job.id);
    this.ev.update(job);
    this.ev.finished(job);
  }

  private scheduleUpdate(job: Job): void {
    if (this.pendingUpdate.has(job.id)) return;
    this.pendingUpdate.set(
      job.id,
      setTimeout(() => {
        this.pendingUpdate.delete(job.id);
        this.ev.update(job);
      }, 150),
    );
  }

  /** Tools the partner uses to run background work. */
  tools(): FlowTool[] {
    return [
      {
        name: "start_job",
        description:
          "Start a shell command in the background on the box and return immediately. Use this for anything that may take more than ~10 seconds: test suites, builds, installs, dev servers, long scripts. The result is delivered to you automatically as a <flow_job_result> message when the job ends, so don't poll.",
        inputSchema: {
          type: "object",
          properties: {
            command: { type: "string", description: "Shell command, run with bash -lc." },
            title: { type: "string", description: "Short label the user sees, e.g. 'unit tests'." },
            cwd: { type: "string", description: "Working directory. Defaults to the project root." },
          },
          required: ["command", "title"],
          additionalProperties: false,
        },
        handler: async (args: { command: string; title: string; cwd?: string }) => {
          const job = this.start(args.command, args.title, args.cwd ?? null);
          return {
            job_id: job.id,
            status: "running",
            note: "Running in the background. Keep working or end your turn; the result will arrive as a <flow_job_result> message.",
          };
        },
      },
      {
        name: "job_status",
        description: "Check a background job's status and the tail of its output. Only use when you need partial output early.",
        inputSchema: {
          type: "object",
          properties: {
            job_id: { type: "string" },
            tail_lines: { type: "number", description: "How many trailing output lines to return (default 40)." },
          },
          required: ["job_id"],
          additionalProperties: false,
        },
        handler: async (args: { job_id: string; tail_lines?: number }) => {
          const job = this.jobs.get(args.job_id);
          if (!job) throw new Error(`No job ${args.job_id}`);
          return {
            job_id: job.id,
            status: job.status,
            exit_code: job.exitCode,
            elapsed_s: Math.round(((job.endedAt ?? Date.now()) - job.startedAt) / 1000),
            output_tail: tailLines(job.tail, args.tail_lines ?? 40),
          };
        },
      },
      {
        name: "cancel_job",
        description: "Stop a running background job.",
        inputSchema: {
          type: "object",
          properties: { job_id: { type: "string" } },
          required: ["job_id"],
          additionalProperties: false,
        },
        handler: async (args: { job_id: string }) => ({ cancelled: this.cancel(args.job_id) }),
      },
    ];
  }
}

export function tailLines(text: string, n: number): string {
  const lines = text.replace(/\s+$/, "").split("\n");
  return lines.slice(-n).join("\n");
}

/** The message the partner receives when a job ends. */
export function jobResultMessage(job: Job): string {
  const secs = Math.round(((job.endedAt ?? Date.now()) - job.startedAt) / 1000);
  return [
    `<flow_job_result job_id="${job.id}" title="${job.title.replace(/"/g, "'")}" status="${job.status}" exit_code="${job.exitCode ?? ""}" duration_s="${secs}">`,
    tailLines(job.tail, 60),
    "</flow_job_result>",
    "This is an automatic message from Flow, not the user. Continue with the work it unblocks, and tell the user the outcome in a sentence.",
  ].join("\n");
}
