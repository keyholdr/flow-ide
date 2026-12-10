import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { renderMarkdown } from "./markdown";

const START_WPM = 780;
const PEAK_WPM = 1320;
const RAMP_MS = 2500;
const BACKLOG_WPM_PER_WORD = 4;
const MAX_WPM = 2100;
const SENTENCE_PAUSE_MS = 110;
const PARAGRAPH_PAUSE_MS = 180;
const CODE_SPEEDUP = 4;
const FLY_MS = 220;
const pageLoadedAt = Date.now();

function wpmAt(elapsed: number): number {
  return PEAK_WPM - (PEAK_WPM - START_WPM) * Math.exp(-elapsed / RAMP_MS);
}

type Token = { end: number; code: boolean; pause: number };

function pauseAfter(word: string, code: boolean): number {
  if (code) return 0;
  if (/\n\s*\n/.test(word)) return PARAGRAPH_PAUSE_MS;
  const bare = word.trim().replace(/["'”’)\]*]+$/, "");
  if (!/[.!?]$/.test(bare) || /^\d+\.$/.test(bare) || /\..+\./.test(bare)) return 0;
  return SENTENCE_PAUSE_MS;
}

function tokenize(text: string): Token[] {
  const out: Token[] = [];
  const re = /\S+\s*/g;
  let inFence = false;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[0].startsWith("```")) inFence = !inFence;
    out.push({ end: m.index + m[0].length, code: inFence, pause: pauseAfter(m[0], inFence) });
  }
  return out;
}

export function PacedMarkdown({ text, streaming, at }: { text: string; streaming: boolean; at: number }) {
  const animate = useRef(at >= pageLoadedAt - 2000);
  const [shown, setShown] = useState(() => (animate.current ? 0 : Number.MAX_SAFE_INTEGER));
  const budget = useRef(1);
  const last = useRef<number | null>(null);
  const startedAt = useRef<number | null>(null);
  const pausedUntil = useRef(0);
  const el = useRef<HTMLDivElement>(null);
  const revealedAt = useRef<number[]>([]);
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
      startedAt.current ??= now;
      const toks = tokenize(text);
      setShown((s) => {
        if (s >= toks.length) return s;
        if (now < pausedUntil.current) return s;
        const backlog = toks.length - s;
        const wpm = Math.min(MAX_WPM, wpmAt(now - startedAt.current!) + backlog * BACKLOG_WPM_PER_WORD);
        const rate = (wpm / 60000) * (toks[s]?.code ? CODE_SPEEDUP : 1);
        budget.current += (now - prev) * rate;
        let next = s;
        while (budget.current >= 1 && next < toks.length) {
          next++;
          budget.current -= toks[next - 1]?.code ? 1 / CODE_SPEEDUP : 1;
          const pause = next < toks.length ? toks[next - 1].pause : 0;
          if (pause) {
            pausedUntil.current = now + pause;
            budget.current = Math.min(budget.current, 0);
            break;
          }
        }
        return Math.max(next, 1);
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [text, done]);

  const visible = done ? text : text.slice(0, tokens[shown - 1]?.end ?? 0);
  const html = renderMarkdown(visible || "");

  useLayoutEffect(() => {
    const root = el.current;
    if (!root || !animate.current) return;
    const now = performance.now();
    const times = revealedAt.current;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    let index = 0;
    for (const node of nodes) {
      const parts = (node.nodeValue ?? "").split(/(\s+)/);
      let fresh = false;
      for (const part of parts) {
        if (!part || /^\s+$/.test(part)) continue;
        times[index] ??= now;
        if (now - times[index] < FLY_MS) fresh = true;
        index++;
      }
      if (!fresh) continue;
      index -= parts.filter((x) => x && !/^\s+$/.test(x)).length;
      const frag = document.createDocumentFragment();
      for (const part of parts) {
        if (!part) continue;
        if (/^\s+$/.test(part)) {
          frag.appendChild(document.createTextNode(part));
          continue;
        }
        const age = now - times[index++];
        if (age < FLY_MS) {
          const span = document.createElement("span");
          span.className = "fly";
          span.style.animationDelay = `${-age}ms`;
          span.textContent = part;
          frag.appendChild(span);
        } else frag.appendChild(document.createTextNode(part));
      }
      node.replaceWith(frag);
    }
    times.length = Math.min(times.length, index);
  });

  return (
    <div
      ref={el}
      className="md"
      title={streaming || !done ? "Click to show all" : undefined}
      onClick={() => setShown(Number.MAX_SAFE_INTEGER)}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
