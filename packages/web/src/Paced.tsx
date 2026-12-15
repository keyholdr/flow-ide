import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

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

interface Props {
  text: string;
  streaming: boolean;
  animate: boolean;
  turnId?: string;
  onWord: (turnId: string) => void;
}

export const PacedMarkdown = memo(function PacedMarkdown({ text, streaming, animate, turnId, onWord }: Props) {
  const [reduceMotion, setReduceMotion] = useState(reduced.matches);
  const [skipped, setSkipped] = useState(false);
  const enabled = animate && !skipped && !reduceMotion;
  const tokens = useMemo(() => enabled ? tokenize(text) : [], [enabled, text]);
  const [shown, setShown] = useState(1);
  const clock = useRef({ started: 0, last: 0, budget: 0, revealed: 0 });
  const el = useRef<HTMLDivElement>(null);
  const revealedAt = useRef<number[]>([]);
  const done = shown >= tokens.length;

  useEffect(() => {
    if (!animate) return;
    const change = () => setReduceMotion(reduced.matches);
    change();
    reduced.addEventListener("change", change);
    return () => reduced.removeEventListener("change", change);
  }, [animate]);

  useEffect(() => {
    if (!enabled || !tokens.length) return;
    const c = clock.current;
    const now = performance.now();
    if (!c.started) c.started = c.last = c.revealed = now;
    if (done) return;
    let next = shown;
    let raf: number;
    const tick = (time: number) => {
      const previous = tokens[next - 1];
      // The next chunk can supply punctuation or a paragraph break after the word appeared.
      const resume = c.revealed + (previous?.pause ?? 0);
      const elapsed = Math.max(0, time - Math.max(c.last, resume));
      c.last = time;
      const wpm = Math.min(MAX_WPM, wpmAt(time - c.started) + (tokens.length - next) * BACKLOG_WPM_PER_WORD);
      c.budget += Math.min(100, elapsed) * wpm / 60000;
      while (next < tokens.length && time >= resume) {
        const cost = tokens[next].code ? 1 / CODE_SPEEDUP : 1;
        if (c.budget < cost) break;
        c.budget -= cost;
        c.revealed = time;
        if (tokens[next++].pause) {
          c.budget = 0;
          break;
        }
      }
      setShown(next);
      if (next < tokens.length) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [tokens, enabled, done, shown]);

  const visible = done ? text : text.slice(0, tokens[shown - 1]?.end ?? 0);
  const html = useMemo(() => renderMarkdown(visible), [visible]);
  const reported = useRef(false);
  useLayoutEffect(() => {
    const root = el.current;
    if (!root) return;
    if (!reported.current && turnId && /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(root.textContent ?? "")) {
      reported.current = true;
      requestAnimationFrame(() => {
        if (root.isConnected) onWord(turnId);
      });
    }
    if (!enabled) return;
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
        if (index > 1 && age < FLY_MS) {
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
  }, [html, enabled, turnId, onWord]);

  const canSkip = enabled && (streaming || !done);
  return (
    <div
      ref={el}
      className="md"
      title={canSkip ? "Click to show all" : undefined}
      onClick={canSkip ? () => setSkipped(true) : undefined}
      tabIndex={canSkip ? 0 : undefined}
      onKeyDown={(e) => {
        if (canSkip && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          setSkipped(true);
        }
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
