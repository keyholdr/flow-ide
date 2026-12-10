import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Box } from "../box.js";
import { CodexAgent } from "../codex-agent.js";
import { jobResultMessage, JobManager } from "../jobs.js";
import type { ServerMessage } from "../protocol.js";
import { Session } from "../session.js";

const here = dirname(fileURLToPath(import.meta.url));

function fakeBox(stderr: string[]): Box {
  return {
    label: "fake",
    prepare: async () => "/tmp",
    spawnAppServer: () => {
      const p = spawn(process.execPath, [join(here, "fake-app-server.js")], { stdio: ["pipe", "pipe", "pipe"] });
      p.stderr.on("data", (d) => stderr.push(...d.toString().split("\n").filter(Boolean)));
      return p;
    },
  };
}

const until = async (cond: () => boolean, ms = 5000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

test("codex bridge: handshake, ultrafast tier, streamed turn, start_job round trip", async () => {
  const stderr: string[] = [];
  const session = new Session(
    (ev, tools) => new CodexAgent({ box: fakeBox(stderr), tier: "ultrafast", sandbox: "danger-full-access", tools }, ev),
    { provider: "codex", box: "fake" },
  );
  const seen: ServerMessage[] = [];
  session.subscribe((m) => seen.push(m));
  await session.start();
  await until(() => session.snapshot().status.connection === "ready");

  const snap = session.snapshot();
  assert.equal(snap.status.serviceTier, "ultrafast");
  assert.equal(snap.status.model, "fast-model");
  assert.match(snap.status.account ?? "", /dev@example.com/);
  const ts = stderr.find((l) => l.startsWith("THREAD_START"))!;
  assert.deepEqual(JSON.parse(ts.slice(13)).tools, ["start_job", "job_status", "cancel_job"]);

  await session.handle({ type: "send", text: "run the tests" }, () => {});
  await until(() => session.snapshot().jobs.some((j) => j.status === "succeeded"));
  const s2 = session.snapshot();
  // User message shown once (local echo deduped against codex's echo).
  assert.equal(s2.timeline.filter((t) => t.kind === "user").length, 1);
  const agent = s2.timeline.find((t) => t.kind === "agent");
  assert.equal(agent && agent.kind === "agent" && agent.text, "On it.");
  assert.equal(s2.jobs[0].tail.trim(), "hi");
  assert.ok(s2.turn.firstResponseMs !== null);
  const tool = stderr.find((l) => l.startsWith("TOOL_RESULT"))!;
  assert.match(tool, /"success":true/);
  assert.match(tool, /job-1/);
  session.agent.stop();
});

test("job result message carries status and output tail", async () => {
  const jm = new JobManager(
    (_cmd, _cwd, onOut) => {
      onOut("line1\nline2\n");
      return { done: Promise.resolve(3), cancel: () => {} };
    },
    { update: () => {}, finished: () => {} },
  );
  const job = jm.start("false", "lint");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(job.status, "failed");
  const msg = jobResultMessage(job);
  assert.match(msg, /status="failed"/);
  assert.match(msg, /exit_code="3"/);
  assert.match(msg, /line2/);
});
