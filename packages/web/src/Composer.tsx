import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Flow } from "./store";

export function Composer({ flow, inputRef, onSubmit }: {
  flow: Flow;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onSubmit: () => void;
}) {
  const { connected, status, turn } = flow.state;
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const retry = useRef<{ text: string; id: string } | null>(null);
  const ready = connected && status.connection === "ready";
  const focused = useRef(false);

  useEffect(() => {
    if (ready && !focused.current) {
      focused.current = true;
      if (document.activeElement === document.body) inputRef.current?.focus();
    }
  }, [ready, inputRef]);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (draft) el.style.height = Math.min(el.scrollHeight, 240) + "px";
  }, [draft, inputRef]);

  async function submit() {
    const text = draft.trim();
    if (!text || sending || !ready) return;
    const id = retry.current?.text === text ? retry.current.id : crypto.randomUUID();
    retry.current = { text, id };
    setSending(true);
    setError("");
    onSubmit();
    try {
      await flow.request({ type: "send", text }, id);
      retry.current = null;
      setDraft((value) => value === draft ? "" : value);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Message delivery failed. Please retry.");
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      {error && <div role="alert" className="notice error">{error}</div>}
      <div className="input-row">
        <textarea
          ref={inputRef}
          rows={1}
          value={draft}
          maxLength={128000}
          aria-label="Message Flow"
          placeholder={turn.active ? "Add to what Flow is doing… (Esc to stop)" : "What are we working on?"}
          onChange={(e) => {
            if (!draft && e.target.value && ready) flow.send({ type: "typing" });
            setDraft(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        {turn.active && <button className="stop" disabled={!connected} onClick={() => flow.send({ type: "interrupt" })} title="Stop (Esc)">Stop</button>}
        {(!turn.active || draft.trim()) && (
          <button className="send" disabled={!ready || sending || !draft.trim()} onClick={submit}>
            {sending ? "Sending…" : "Send"}
          </button>
        )}
      </div>
    </>
  );
}
