import { Composer } from "./Composer";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);

  const followNow = useRef(() => {});

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let raf = 0;
    let lastPosition = el.scrollTop;
    const follow = () => {
      raf = 0;
      if (!stick.current) return;
      const target = el.scrollHeight - el.clientHeight;
      const gap = target - el.scrollTop;
      if (gap <= 0.5) return;
      el.scrollTop = reduced.matches || gap > el.clientHeight ? target : el.scrollTop + Math.max(1, gap * 0.24);
      lastPosition = el.scrollTop;
      if (target - el.scrollTop > 0.5) raf = requestAnimationFrame(follow);
    };
    const schedule = () => {
      if (stick.current && !raf) raf = requestAnimationFrame(follow);
    };
    const onScroll = () => {
      if (el.scrollTop < lastPosition - 0.5) stick.current = false;
      if (el.scrollHeight - el.scrollTop - el.clientHeight <= 1) stick.current = true;
      lastPosition = el.scrollTop;
    };
    followNow.current = () => { stick.current = true; schedule(); };
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    el.addEventListener("scroll", onScroll);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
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
        if (e.isComposing) return;
        if (panel) setPanel(null);
        else if (state.turn.active) flow.send({ type: "interrupt" });
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.turn.active, panel, flow.send]);

  const edits = useMemo(() => state.timeline.flatMap((it) =>
    it.kind === "fileChange" && it.status === "completed" ? it.changes : []
  ), [state.timeline]);
  const latest = useMemo(() => splitDiff(state.lastTurnDiff ?? ""), [state.lastTurnDiff]);
  const changes = edits.length ? edits : latest;
  const revision = edits.filter((f) => f.path === openPath || f.path === `${state.status.cwd}/${openPath}`).length;
  const changeCount = new Set(changes.map((f) => f.path)).size;
  const openFile = useCallback((p: string) => {
    setOpenPath(p);
    setPanel("files");
  }, []);
  const cancelJob = useCallback((jobId: string) => flow.send({ type: "job/cancel", jobId }), [flow.send]);
  const firstWord = flow.latency?.firstWordMs;

  const s = state.status;
  return (
    <div className={`app ${panel ? "with-panel" : ""}`}>
      <header className="bar">
        <div className="brand">
          <span className={`pulse ${state.turn.active ? "on" : ""}`} /> Flow
        </div>
        <div className="meta">
          {firstWord != null && (
            <span className={firstWord < 1000 ? "good" : "slow"} title={latencyTitle(flow.latency)}>
              {firstWord} ms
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

      <main className="conversation" ref={scrollRef}>
        <div className="column">
          {state.timeline.length === 0 && (
            <div className="intro">
              <h1>One problem. One partner.</h1>
              <p className="muted">
                Say what you're working on. Long-running work happens in the background, and you'll see every change and why it was made.
              </p>
            </div>
          )}
          <Timeline items={state.timeline} jobs={state.jobs} history={state.history} onWord={flow.onWord} onOpenFile={openFile} onCancelJob={cancelJob} />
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
          <Composer flow={flow} inputRef={inputRef} onSubmit={() => followNow.current()} />
          {state.connected && <ModelBar status={s} onChange={(settings) => flow.send({ type: "settings", settings })} />}
          <div className="corner"><span title={s.cwd ?? ""}>{s.box}</span>{s.account && <span>{s.account}</span>}</div>
        </div>
      </footer>

      {panel && (
        <aside className="panel">
          {panel === "changes" ? (
            <div className="changes-panel">
              <div className="panel-title">{edits.length ? "Applied edits this session" : "Latest turn diff"}</div>
              {edits.length > 0 && latest.length > 0 && (
                <details className="latest-diff">
                  <summary>Combined diff for the latest turn</summary>
                  <Diff diff={state.lastTurnDiff!} />
                </details>
              )}
              {changes.map((f, i) => (
                <div key={i} className="change">
                  <div className="change-path">
                    <button className="link" onClick={() => openFile(f.path)}>{f.path}</button>
                  </div>
                  <Diff diff={f.diff} />
                </div>
              ))}
              {changeCount === 0 && <div className="empty muted">No changes yet.</div>}
            </div>
          ) : (
            <Files flow={flow} revision={revision} openPath={openPath} onOpen={setOpenPath} />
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
    `Send → acknowledgment: ${ms(l.ackMs)}`,
    `First event: ${ms(l.firstEventMs)}`,
    `First word: ${ms(l.firstWordMs)}`,
  ].join("\n");
}
