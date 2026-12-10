import { useEffect, useState } from "react";
import type { Job } from "../../server/src/protocol";

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function elapsed(job: Job, now: number) {
  const s = Math.round(((job.endedAt ?? now) - job.startedAt) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** Inline card in the conversation where the job was started. */
export function JobCard({ job, onCancel }: { job: Job; onCancel: () => void }) {
  const [open, setOpen] = useState(false);
  const now = useNow(job.status === "running");
  const lastLine = job.tail.trimEnd().split("\n").pop() ?? "";
  return (
    <div className={`tool job ${job.status}`}>
      <div className="tool-head" onClick={() => setOpen(!open)}>
        <span className={`dot ${job.status}`} />
        <span className="job-title">{job.title}</span>
        <span className="muted">
          {job.status === "running" ? "running in background" : job.status} · {elapsed(job, now)}
        </span>
        {job.status === "running" && (
          <button
            className="link"
            onClick={(e) => {
              e.stopPropagation();
              onCancel();
            }}
          >
            stop
          </button>
        )}
      </div>
      {!open && lastLine && <div className="job-last">{lastLine}</div>}
      {open && (
        <>
          <code className="cmd block">{job.command}</code>
          <pre className="output">{job.tail || "(no output yet)"}</pre>
        </>
      )}
    </div>
  );
}

/** A quiet strip above the composer: what's running right now. No badges, no sounds. */
export function JobsStrip({ jobs }: { jobs: Job[] }) {
  const running = jobs.filter((j) => j.status === "running");
  const now = useNow(running.length > 0);
  if (running.length === 0) return null;
  return (
    <div className="jobs-strip">
      {running.map((j) => (
        <span key={j.id} className="chip">
          <span className="dot running" /> {j.title} · {elapsed(j, now)}
        </span>
      ))}
    </div>
  );
}
