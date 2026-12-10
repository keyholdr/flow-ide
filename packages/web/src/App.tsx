import { useEffect, useMemo, useRef, useState } from "react";
import { Diff, splitDiff } from "./Diff";
import { Files } from "./Files";
import { JobsStrip } from "./Jobs";
import { ModelBar } from "./ModelBar";
import { useFlow } from "./store";
import { Timeline } from "./Timeline";

type Panel = "changes" | "files" | null;

export function App() {
  const flow = useFlow();
  const { state } = flow;
  const [panel, setPanel] = useState<Panel>(null);
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);

  const ready = state.status.connection === "ready";

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    let raf = 0;
    const follow = () => {
      const target = el.scrollHeight - el.clientHeight;
      const gap = target - el.scrollTop;
      if (stick.current && gap > 0.5) el.scrollTop = gap > el.clientHeight ? target : el.scrollTop + Math.max(1, gap * 0.24);
      raf = requestAnimationFrame(follow);
    };
    raf = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setOpenPath(null);
        setPanel("files");
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setPanel((p) => (p === "changes" ? null : "changes"));
      } else if (e.key === "Escape") {
        if (state.turn.active) flow.send({ type: "interrupt" });
        else if (panel) setPanel(null);
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.turn.active, panel, flow]);

  const allChanges = useMemo(() => {
    const map = new Map<string, { path: string; diff: string }>();
    for (const it of state.timeline) {
      if (it.kind === "fileChange") for (const c of it.changes) map.set(c.path, { path: c.path, diff: c.diff });
    }
    return [...map.values()];
  }, [state.timeline]);
  const turnFiles = state.lastTurnDiff ? splitDiff(state.lastTurnDiff) : [];
  const changeCount = turnFiles.length || allChanges.length;

  const submit = () => {
    const text = draft.trim();
    if (!text || !ready) return;
    flow.send({ type: "send", text });
    setDraft("");
    stick.current = true;
  };

  const openFile = (p: string) => {
    setOpenPath(p);
    setPanel("files");
  };

  const s = state.status;
  return (
    <div className={`app ${panel ? "with-panel" : ""}`}>
      <header className="bar">
        <div className="brand">
          <span className={`pulse ${state.turn.active ? "on" : ""}`} /> Flow
        </div>
        <div className="meta">
          {state.turn.firstResponseMs != null && (
            <span className={state.turn.firstResponseMs < 1000 ? "good" : "slow"} title={latencyTitle(state.turn.latency)}>
              {state.turn.firstResponseMs} ms
            </span>
          )}
        </div>
        <nav>
          <button className={panel === "changes" ? "on" : ""} onClick={() => setPanel(panel === "changes" ? null : "changes")} title="Changes (⌘D)">
            Changes{changeCount ? ` ${changeCount}` : ""}
          </button>
          <button className={panel === "files" ? "on" : ""} onClick={() => setPanel(panel === "files" ? null : "files")} title="Files (⌘P)">
            Files
          </button>
        </nav>
      </header>

      <main
        className="conversation"
        ref={scrollRef}
        onWheel={(e) => {
          if (e.deltaY < 0) stick.current = false;
        }}
        onTouchMove={() => (stick.current = false)}
        onKeyDown={(e) => {
          if (["ArrowUp", "PageUp", "Home"].includes(e.key)) stick.current = false;
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) stick.current = true;
        }}
      >
        <div className="column">
          {state.timeline.length === 0 && (
            <div className="intro">
              <h1>One problem. One partner.</h1>
              <p className="muted">
                Say what you're working on. Long-running work happens in the background, and you'll see every change and why it was made.
              </p>
            </div>
          )}
          <Timeline items={state.timeline} jobs={state.jobs} onOpenFile={openFile} onCancelJob={(jobId) => flow.send({ type: "job/cancel", jobId })} />
          {state.turn.active && !state.timeline.some((t) => t.kind === "agent" && t.streaming) && <div className="thinking">working…</div>}
        </div>
      </main>

      <footer className="composer">
        <div className="column">
          <JobsStrip jobs={state.jobs} />
          {!state.connected && <div className="notice warn">Reconnecting to Flow…</div>}
          {s.connection === "starting" && <div className="notice info">{s.detail ?? "Starting…"}</div>}
          {s.connection === "error" && <pre className="notice error">{s.detail}</pre>}
          {s.connection === "needs-login" && (
            <div className="login">
              {state.login ? (
                <>
                  Open{" "}
                  <a href={state.login.verificationUrl} target="_blank" rel="noreferrer">
                    {state.login.verificationUrl}
                  </a>{" "}
                  and enter <code className="code-big">{state.login.userCode}</code>
                </>
              ) : (
                <>
                  {s.detail} <button onClick={() => flow.send({ type: "login" })}>Sign in with ChatGPT</button>
                </>
              )}
            </div>
          )}
          <div className="input-row">
            <textarea
              ref={inputRef}
              autoFocus
              rows={1}
              value={draft}
              disabled={!ready}
              placeholder={state.turn.active ? "Add to what Flow is doing… (Esc to stop)" : ready ? "What are we working on?" : ""}
              onChange={(e) => {
                if (!draft && e.target.value) flow.send({ type: "typing" });
                setDraft(e.target.value);
                e.target.style.height = "auto";
                e.target.style.height = Math.min(e.target.scrollHeight, 240) + "px";
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            {state.turn.active ? (
              <button className="stop" onClick={() => flow.send({ type: "interrupt" })} title="Stop (Esc)">
                Stop
              </button>
            ) : (
              <button className="send" disabled={!ready || !draft.trim()} onClick={submit}>
                Send
              </button>
            )}
          </div>
          <ModelBar status={s} onChange={(settings) => flow.send({ type: "settings", settings })} />
        </div>
      </footer>

      <div className="corner">
        <span title={s.cwd ?? ""}>{s.box}</span>
        {s.account ? (
          <span>{s.account}</span>
        ) : s.connection === "needs-login" ? (
          <button className="link" onClick={() => flow.send({ type: "login" })}>
            Sign in with ChatGPT
          </button>
        ) : null}
      </div>

      {panel && (
        <aside className="panel">
          {panel === "changes" ? (
            <div className="changes-panel">
              <div className="panel-title">{turnFiles.length ? "Changed in the latest turn" : "Changed this session"}</div>
              {(turnFiles.length ? turnFiles : allChanges).map((f) => (
                <div key={f.path} className="change">
                  <div className="change-path">
                    <a onClick={() => openFile(f.path)}>{f.path}</a>
                  </div>
                  <Diff diff={f.diff} />
                </div>
              ))}
              {changeCount === 0 && <div className="empty muted">No changes yet.</div>}
            </div>
          ) : (
            <Files flow={flow} openPath={openPath} onOpen={setOpenPath} />
          )}
        </aside>
      )}
    </div>
  );
}

function latencyTitle(l: { ackMs: number | null; firstEventMs: number | null; firstWordMs: number | null } | null): string {
  if (!l) return "Time from your message to the partner's first word";
  const ms = (v: number | null) => (v == null ? "n/a" : `${v} ms`);
  return [
    "Time from your message to the partner's first word",
    `Flow → codex accepted: ${ms(l.ackMs)}`,
    `First sign of life (thinking or tool): ${ms(l.firstEventMs)}`,
    `First word: ${ms(l.firstWordMs)}`,
  ].join("\n");
}
