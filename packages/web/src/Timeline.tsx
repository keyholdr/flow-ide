import { memo, useState } from "react";
import type { Job, TimelineItem } from "../../server/src/protocol";
import { Diff } from "./Diff";
import { JobCard } from "./Jobs";
import { renderMarkdown } from "./markdown";
import { PacedMarkdown } from "./Paced";

export function Timeline({
  items,
  history,
  onWord,
  jobs,
  onOpenFile,
  onCancelJob,
}: {
  items: TimelineItem[];
  history: Set<string>;
  onWord: (turnId: string) => void;
  jobs: Job[];
  onOpenFile: (path: string) => void;
  onCancelJob: (id: string) => void;
}) {
  const last = items.at(-1);
  return (
    <div className="timeline">
      {items.map((it) => {
        switch (it.kind) {
          case "user":
            return (
              <div key={it.id} className="msg user">
                <div className="bubble">{it.text}
                  {it.delivery === "failed" && <div className="bad">Delivery failed</div>}
                </div>
              </div>
            );
          case "agent":
            return (
              <div key={it.id} className="msg agent">
                <PacedMarkdown
                  text={it.text} streaming={it.streaming} turnId={it.turnId} onWord={onWord}
                  animate={it === last && !history.has(it.id)}
                />
              </div>
            );
          case "reasoning":
            return it.text ? <Reasoning key={it.id} text={it.text} /> : null;
          case "command":
            return <Command key={it.id} item={it} />;
          case "fileChange":
            return <FileChangeCard key={it.id} item={it} onOpenFile={onOpenFile} />;
          case "job": {
            const job = jobs.find((j) => j.id === it.jobId);
            return job ? <JobCard key={it.id} job={job} onCancel={() => onCancelJob(job.id)} /> : null;
          }
          case "notice":
            return (
              <div key={it.id} className={`notice ${it.tone}`}>
                {it.text}
              </div>
            );
        }
      })}
    </div>
  );
}

const Reasoning = memo(function Reasoning({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="reasoning">
      <button className="link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "▾" : "▸"} thinking</button>
      {open && <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />}
    </div>
  );
});

const Command = memo(function Command({ item }: { item: Extract<TimelineItem, { kind: "command" }> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`tool command ${item.status}`}>
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`dot ${item.status}`} />
        <code className="cmd">{item.command}</code>
        {item.durationMs != null && <span className="muted">{(item.durationMs / 1000).toFixed(1)}s</span>}
        {item.exitCode != null && item.exitCode !== 0 && <span className="bad">exit {item.exitCode}</span>}
      </button>
      {open && item.output && <pre className="output">{item.output}</pre>}
    </div>
  );
});

const FileChangeCard = memo(function FileChangeCard({
  item,
  onOpenFile,
}: {
  item: Extract<TimelineItem, { kind: "fileChange" }>;
  onOpenFile: (path: string) => void;
}) {
  const [open, setOpen] = useState(item.changes.length === 1);
  return (
    <div className={`tool filechange ${item.status}`}>
      <div className="tool-head">
        <button className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className={`dot ${item.status}`} />
          {item.status === "running" ? "Editing" : item.status === "failed" ? "Failed to edit" : "Edited"} {item.changes.length} file{item.changes.length === 1 ? "" : "s"}
        </button>
        <span className="files">
          {item.changes.map((c) => (
            <button
              key={c.path}
              className={`link file ${c.kind}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenFile(c.path);
              }}
            >
              {c.path.split("/").pop()}
            </button>
          ))}
        </span>
      </div>
      {open &&
        item.changes.map((c) => (
          <div key={c.path} className="change">
            <div className="change-path">
              <span className={`kind ${c.kind}`}>{c.kind}</span> {c.path}
            </div>
            {c.diff && <Diff diff={c.diff} />}
          </div>
        ))}
    </div>
  );
});
