#!/usr/bin/env node
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ExeDevBox, LocalBox, type Box } from "./box.js";
import { CodexAgent } from "./codex-agent.js";
import { MockAgent } from "./mock-agent.js";
import { serve } from "./server.js";
import { Session } from "./session.js";

const HELP = `flow: one fast partner, one thread.

Usage:
  flow --box <name> [--repo <git-url>] [--dir <path>]   Work on an exe.dev box
  flow --local [--dir <path>]                           Run codex on this machine
  flow --mock                                           Offline mock partner (UI development)

Options:
  --box <name>       exe.dev box name (host defaults to <name>.exe.xyz)
  --host <host>      SSH host override for the box
  --create           Create the box with "ssh exe.dev new" if absent from the VM list
  --repo <url>       Git repository to clone onto the box on first run
  --dir <path>       Working directory (on the box, or locally with --local)
  --model <id>       Codex model (default: a model supporting the requested tier)
  --tier <tier>      ultrafast (default) | fast | default
  --effort <level>   Reasoning effort (default low; e.g. medium, high)
  --sandbox <mode>   danger-full-access (default on a box) | workspace-write | read-only
  --port <n>         Local UI port (default 4317)
  --warm             Sample idle conversations on typing (uses model quota)
  --dev              Allow the Vite development proxy on port 5173
  --no-open          Don't open the browser
`;

const { values } = parseArgs({
  options: {
    box: { type: "string" },
    host: { type: "string" },
    create: { type: "boolean", default: false },
    repo: { type: "string" },
    dir: { type: "string" },
    local: { type: "boolean", default: false },
    mock: { type: "boolean", default: false },
    model: { type: "string" },
    tier: { type: "string", default: process.env.FLOW_TIER ?? "ultrafast" },
    effort: { type: "string", default: process.env.FLOW_EFFORT ?? "low" },
    sandbox: { type: "string" },
    port: { type: "string", default: process.env.FLOW_PORT ?? "4317" },
    warm: { type: "boolean" },
    dev: { type: "boolean" },
    "no-open": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help || (!values.box && !values.local && !values.mock)) {
  process.stdout.write(HELP);
  process.exit(values.help ? 0 : 1);
}

const here = dirname(fileURLToPath(import.meta.url));
const webDir = process.env.FLOW_WEB_DIR ?? join(here, "..", "..", "web", "dist");

let session: Session;
if (values.mock) {
  const dir = resolve(values.dir ?? process.cwd());
  session = new Session((ev, tools) => new MockAgent(ev, tools, dir), { provider: "mock", box: "local (mock)" });
} else {
  const box: Box = values.box
    ? new ExeDevBox({ name: values.box, host: values.host, repo: values.repo, dir: values.dir, create: values.create })
    : new LocalBox(resolve(values.dir ?? process.cwd()));
  const sandbox = (values.sandbox ?? (values.box ? "danger-full-access" : "workspace-write")) as
    | "danger-full-access"
    | "workspace-write"
    | "read-only";
  if (!["workspace-write", "read-only", "danger-full-access"].includes(sandbox)) throw new Error("Invalid --sandbox.");
  if (values.host && values.create) throw new Error("Use --create with the default exe.dev host.");
  session = new Session(
    (ev, tools) => new CodexAgent({ box, warm: values.warm, model: values.model, tier: values.tier!, effort: values.effort, sandbox, tools }, ev),
    { provider: "codex", box: box.label },
  );
}

const { url } = await serve(session, { host: "127.0.0.1", port: Number(values.port), webDir, dev: values.dev });
console.log(`Flow is running at ${url}`);
if (!values["no-open"]) openBrowser(url);

session.subscribe((m) => {
  if (m.type === "status" && m.status.detail) console.log(`  ${m.status.detail}`);
  if (m.type === "status" && m.status.connection === "ready" && !m.status.detail) console.log("  Partner ready.");
});
void session.start();

const shutdown = () => {
  session.agent.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function openBrowser(u: string) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  try {
    spawn(cmd, [u], { stdio: "ignore", detached: true, shell: process.platform === "win32" }).on("error", () => {}).unref();
  } catch {
  }
}
