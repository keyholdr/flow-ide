import { useEffect, useRef, useState } from "react";
import { renderMarkdown } from "./markdown";

export const READING_WPM = 400;
const CODE_SPEEDUP = 4;
const pageLoadedAt = Date.now();

function tokenize(text: string): { end: number; code: boolean }[] {
  const out: { end: number; code: boolean }[] = [];
  const re = /\S+\s*/g;
  let inFence = false;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[0].startsWith("```")) inFence = !inFence;
    out.push({ end: m.index + m[0].length, code: inFence });
  }
  return out;
}

export function PacedMarkdown({ text, streaming, at }: { text: string; streaming: boolean; at: number }) {
  const animate = useRef(at >= pageLoadedAt - 2000);
  const [shown, setShown] = useState(() => (animate.current ? 0 : Number.MAX_SAFE_INTEGER));
  const budget = useRef(1);
  const last = useRef<number | null>(null);
  const tokens = tokenize(text);
  const done = shown >= tokens.length;

  useEffect(() => {
    if (!animate.current || done) {
      last.current = null;
      return;
    }
    let raf = 0;
    const tick = (now: number) => {
      const prev = last.current ?? now;
      last.current = now;
      const toks = tokenize(text);
      setShown((s) => {
        if (s >= toks.length) return s;
        const rate = (READING_WPM / 60000) * (toks[s]?.code ? CODE_SPEEDUP : 1);
        budget.current += (now - prev) * rate;
        let next = s;
        while (budget.current >= 1 && next < toks.length) {
          next++;
          budget.current -= toks[next - 1]?.code ? 1 / CODE_SPEEDUP : 1;
        }
        return Math.max(next, 1);
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [text, done]);

  const visible = done ? text : text.slice(0, tokens[shown - 1]?.end ?? 0);
  const typing = streaming || !done;
  return (
    <div
      className={`md ${typing ? "typing" : ""}`}
      title={typing ? "Click to show all" : undefined}
      onClick={() => setShown(Number.MAX_SAFE_INTEGER)}
      dangerouslySetInnerHTML={{ __html: renderMarkdown(visible || "…") }}
    />
  );
}
