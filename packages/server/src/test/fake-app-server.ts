// A tiny stand-in for `codex app-server` used by tests. It speaks just enough of
// the protocol to exercise Flow's bridge: handshake, thread, a streamed turn,
// a dynamic tool call (start_job), and command/exec for the job itself.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const out = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
let serverReqId = 1000;
const waiting = new Map<number, (r: any) => void>();
const log: any[] = [];

function callClient(method: string, params: unknown): Promise<any> {
  const id = serverReqId++;
  out({ id, method, params });
  return new Promise((r) => waiting.set(id, r));
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  const msg = JSON.parse(line);
  log.push(msg);
  if (msg.id !== undefined && !msg.method) {
    waiting.get(msg.id)?.(msg.result ?? msg.error);
    return;
  }
  const { id, method, params } = msg;
  switch (method) {
    case "initialize":
      return out({ id, result: { userAgent: "fake" } });
    case "initialized":
      return;
    case "account/read":
      return out({ id, result: { account: { type: "chatgpt", email: "dev@example.com", planType: "pro" }, requiresOpenaiAuth: true } });
    case "model/list":
      return out({
        id,
        result: {
          data: [
            { id: "fast-model", model: "fast-model", isDefault: true, serviceTiers: [{ id: "fast", name: "Fast", description: "" }, { id: "ultrafast", name: "Ultrafast", description: "" }] },
          ],
        },
      });
    case "thread/start":
      process.stderr.write(`THREAD_START ${JSON.stringify({ tier: params.serviceTier, tools: params.dynamicTools.map((t: any) => t.name), sandbox: params.sandbox })}\n`);
      return out({ id, result: { thread: { id: "th1" }, model: params.model, serviceTier: params.serviceTier } });
    case "turn/start": {
      const text = params.input[0].text as string;
      out({ id, result: { turn: { id: "turn1", status: "inProgress" } } });
      out({ method: "turn/started", params: { threadId: "th1", turn: { id: "turn1", status: "inProgress" } } });
      out({ method: "item/started", params: { threadId: "th1", turnId: "turn1", item: { type: "userMessage", id: "u1", clientId: params.clientUserMessageId, content: params.input } } });
      out({ method: "item/started", params: { threadId: "th1", turnId: "turn1", item: { type: "agentMessage", id: "a1", text: "" } } });
      for (const w of ["On ", "it."]) out({ method: "item/agentMessage/delta", params: { threadId: "th1", turnId: "turn1", itemId: "a1", delta: w } });
      out({ method: "item/completed", params: { threadId: "th1", turnId: "turn1", item: { type: "agentMessage", id: "a1", text: "On it." } } });
      if (text.includes("tests")) {
        const r = await callClient("item/tool/call", { threadId: "th1", turnId: "turn1", callId: "c1", namespace: null, tool: "start_job", arguments: { command: "echo hi", title: "tests" } });
        process.stderr.write(`TOOL_RESULT ${JSON.stringify(r)}\n`);
      }
      out({ method: "turn/completed", params: { threadId: "th1", turn: { id: "turn1", status: "completed" } } });
      return;
    }
    case "command/exec": {
      const child = spawn(params.command[0], params.command.slice(1), { cwd: params.cwd ?? undefined });
      child.stdout.on("data", (d) => out({ method: "command/exec/outputDelta", params: { processId: params.processId, stream: "stdout", deltaBase64: Buffer.from(d).toString("base64"), capReached: false } }));
      child.on("close", (code) => out({ id, result: { exitCode: code, stdout: "", stderr: "" } }));
      return;
    }
    default:
      return out({ id, error: { code: -32601, message: `fake: ${method}` } });
  }
});
