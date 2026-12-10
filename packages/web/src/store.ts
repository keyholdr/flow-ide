import { useEffect, useMemo, useReducer, useRef } from "react";
import type { ClientMessage, ServerMessage, SessionSnapshot } from "../../server/src/protocol";

type State = SessionSnapshot & { connected: boolean };

const empty: State = {
  connected: false,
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
  turn: { active: false, turnId: null, startedAt: null, firstResponseMs: null, latency: null },
  lastTurnDiff: null,
  login: null,
};

type Action = ServerMessage | { type: "connected"; value: boolean };

function reduce(s: State, m: Action): State {
  switch (m.type) {
    case "connected":
      return { ...s, connected: m.value };
    case "snapshot":
      return { ...m.snapshot, connected: true };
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
      else if (it.kind === "command") timeline[i] = { ...it, output: it.output + m.delta };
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

export interface Flow {
  state: State;
  send(msg: ClientMessage): void;
  request<T>(msg: { type: "fs/search"; query: string } | { type: "fs/read"; path: string }): Promise<T>;
}

export function useFlow(): Flow {
  const [state, dispatch] = useReducer(reduce, empty);
  const wsRef = useRef<WebSocket | null>(null);
  const pending = useRef(new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>());

  useEffect(() => {
    let closed = false;
    let timer: number | undefined;
    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${proto}://${location.host}/ws`);
      wsRef.current = ws;
      ws.onopen = () => dispatch({ type: "connected", value: true });
      ws.onmessage = (e) => {
        const msg: ServerMessage = JSON.parse(e.data);
        if (msg.type === "result") {
          const p = pending.current.get(msg.reqId);
          if (p) {
            pending.current.delete(msg.reqId);
            msg.ok ? p.resolve(msg.data) : p.reject(new Error(msg.error));
          }
          return;
        }
        dispatch(msg);
      };
      ws.onclose = () => {
        dispatch({ type: "connected", value: false });
        if (!closed) timer = window.setTimeout(connect, 1000);
      };
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      wsRef.current?.close();
    };
  }, []);

  return useMemo<Flow>(
    () => ({
      state,
      send: (msg) => wsRef.current?.send(JSON.stringify(msg)),
      request: (msg) =>
        new Promise((resolve, reject) => {
          const reqId = Math.random().toString(36).slice(2);
          pending.current.set(reqId, { resolve, reject });
          wsRef.current?.send(JSON.stringify({ ...msg, reqId }));
        }),
    }),
    [state],
  );
}
