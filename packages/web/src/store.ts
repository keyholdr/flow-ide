import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { ClientMessage, Latency, ServerMessage, SessionSnapshot } from "../../server/src/protocol";

type State = SessionSnapshot & { connected: boolean; history: Set<string> };

const empty: State = {
  connected: false,
  history: new Set(),
  status: {
    connection: "starting",
    detail: "Connecting to Flow…",
    provider: "",
    model: null,
    serviceTier: null,
    effort: null,
    account: null,
    box: "",
    cwd: null,
    models: [],
  },
  timeline: [],
  jobs: [],
  turn: { active: false, turnId: null, startedAt: null, clientId: null },
  lastTurnDiff: null,
  login: null,
};

type Action = ServerMessage | { type: "connected"; value: boolean };

function reduce(s: State, m: Action): State {
  switch (m.type) {
    case "connected":
      return { ...s, connected: m.value };
    case "snapshot":
      return { ...m.snapshot, connected: true, history: new Set(m.snapshot.timeline.map((i) => i.id)) };
    case "status":
      return { ...s, status: m.status };
    case "item": {
      const i = s.timeline.findIndex((t) => t.id === m.item.id);
      const timeline = s.timeline.slice();
      if (i === -1) timeline.push(m.item);
      else timeline[i] = m.item;
      return { ...s, timeline };
    }
    case "delta": {
      const i = s.timeline.findIndex((t) => t.id === m.id);
      if (i === -1) return s;
      const timeline = s.timeline.slice();
      const it = timeline[i];
      if (it.kind === "agent" || it.kind === "reasoning") timeline[i] = { ...it, text: it.text + m.delta };
      else if (it.kind === "command") timeline[i] = { ...it, output: (it.output + m.delta).slice(-64_000) };
      return { ...s, timeline };
    }
    case "turn":
      return { ...s, turn: m.turn };
    case "job": {
      const i = s.jobs.findIndex((j) => j.id === m.job.id);
      const jobs = s.jobs.slice();
      if (i === -1) jobs.push(m.job);
      else jobs[i] = m.job;
      return { ...s, jobs };
    }
    case "diff":
      return { ...s, lastTurnDiff: m.diff };
    case "login":
      return { ...s, login: m.login };
    default:
      return s;
  }
}

type Request = { type: "fs/search"; query: string } | { type: "fs/read"; path: string } | { type: "send"; text: string };
type Sample = Latency & { clientId: string; turnId: string | null; at: number };
export interface Flow {
  state: State;
  latency: Latency | null;
  onWord(turnId: string): void;
  send(msg: ClientMessage): boolean;
  request<T>(msg: Request, id?: string): Promise<T>;
}

export function useFlow(): Flow {
  const [state, dispatch] = useReducer(reduce, empty);
  const [latency, setLatency] = useState<Latency | null>(null);
  const sample = useRef<Sample | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const pending = useRef(new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>());

  useEffect(() => {
    let closed = false;
    let timer: number | undefined;
    let socket: WebSocket | undefined;
    const retry = () => {
      if (closed) return;
      wsRef.current = null;
      sample.current = null;
      dispatch({ type: "connected", value: false });
      for (const req of pending.current.values()) req.reject(new Error("Connection lost. Please retry."));
      pending.current.clear();
      timer = window.setTimeout(connect, 1000);
    };
    async function connect() {
      try {
        const response = await fetch("/flow-session", {
          method: "POST", headers: { "X-Flow-Client": "web" }, signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error("Cannot connect to Flow.");
        const token = await response.text();
        if (closed) return;
        const proto = location.protocol === "https:" ? "wss" : "ws";
        const ws = new WebSocket(`${proto}://${location.host}/ws`, token);
        socket = ws;
        ws.onclose = retry;
        ws.onmessage = (e) => {
          if (closed || ws !== socket) return;
          const msg: ServerMessage = JSON.parse(e.data);
          const current = sample.current;
          if (msg.type === "snapshot") wsRef.current = ws;
          if (msg.type === "result") {
            if (current && current.clientId === "u:" + msg.reqId) {
              if (!msg.ok) sample.current = null;
              else current.ackMs = Math.round(performance.now() - current.at);
            }
            const req = pending.current.get(msg.reqId);
            if (req) {
              pending.current.delete(msg.reqId);
              msg.ok ? req.resolve(msg.data) : req.reject(new Error(msg.error));
            }
            return;
          }
          if (current && msg.type === "turn" && msg.turn.active) {
            if (msg.turn.clientId === current.clientId) current.turnId = msg.turn.turnId;
            else sample.current = null;
          }
          if (current?.turnId && current.firstEventMs === null && msg.type === "item" && msg.item.kind !== "user") {
            current.firstEventMs = Math.round(performance.now() - current.at);
          }
          dispatch(msg);
        };
      } catch {
        retry();
      }
    }
    void connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      socket?.close();
      wsRef.current = null;
    };
  }, []);

  const onWord = useCallback((turnId: string) => {
    const current = sample.current;
    if (!current || current.turnId !== turnId || current.firstWordMs !== null) return;
    current.firstWordMs = Math.round(performance.now() - current.at);
    setLatency({ ackMs: current.ackMs, firstEventMs: current.firstEventMs, firstWordMs: current.firstWordMs });
    sample.current = null;
  }, []);

  const send = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }, []);

  const request = useCallback(<T,>(msg: Request, reqId: string = crypto.randomUUID()) => {
    if (msg.type === "send") {
      // Steering can continue an existing response, so it has no attributable first word.
      sample.current = { clientId: "u:" + reqId, at: performance.now(), turnId: null, ackMs: null, firstEventMs: null, firstWordMs: null };
      setLatency(null);
    }
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pending.current.delete(reqId);
        reject(new Error("No acknowledgment from Flow. Please retry."));
      }, 40_000);
      pending.current.set(reqId, {
        resolve: (value) => { clearTimeout(timer); resolve(value as T); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      if (!send({ ...msg, reqId })) {
        pending.current.get(reqId)?.reject(new Error("Connection lost. Please retry."));
        pending.current.delete(reqId);
      }
    });
  }, [send]);

  return { state, send, request, latency, onWord };
}
