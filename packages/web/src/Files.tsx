import { useEffect, useRef, useState } from "react";
import type { Flow } from "./store";

interface Props {
  flow: Flow;
  openPath: string | null;
  onOpen: (path: string) => void;
  revision: number;
}

export function Files({ flow, openPath, onOpen, revision }: Props) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<{ query: string; files: string[]; error?: string } | null>(null);
  const [selected, setSelected] = useState(0);
  const [file, setFile] = useState<{ path: string; content?: string; error?: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { request, state: { connected, status } } = flow;
  const ready = connected && status.connection === "ready";
  const results = matches?.query === query ? matches.files : [];

  useEffect(() => {
    if (!openPath) inputRef.current?.focus();
    setQuery("");
  }, [openPath]);

  useEffect(() => {
    setSelected(0);
    setMatches(null);
    if (!ready || !query.trim()) return;
    let live = true;
    const t = setTimeout(() => {
      request<string[]>({ type: "fs/search", query })
        .then((files) => live && setMatches({ query, files }))
        .catch((e) => live && setMatches({ query, files: [], error: e.message }));
    }, 80);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, ready, request]);

  useEffect(() => {
    if (!openPath || !ready) return;
    let live = true;
    setFile(null);
    request<string>({ type: "fs/read", path: openPath })
      .then((content) => live && setFile({ path: openPath, content }))
      .catch((e) => live && setFile({ path: openPath, error: e.message }));
    return () => { live = false; };
  }, [openPath, revision, ready, request]);

  function choose(path: string) {
    onOpen(path);
    setQuery("");
  }

  return (
    <div className="files-panel">
      <input
        ref={inputRef}
        className="search"
        placeholder="Find a file…"
        aria-label="Find a file"
        value={query}
        maxLength={512}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (!results.length || e.nativeEvent.isComposing) return;
          if (e.key === "Enter" && results[selected]) choose(results[selected]);
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const index = (selected + (e.key === "ArrowUp" ? -1 : 1) + results.length) % results.length;
            setSelected(index);
            document.getElementById(`match-${index}`)?.scrollIntoView({ block: "nearest" });
          }
        }}
      />
      {!ready ? <div className="empty muted">Waiting for the project…</div> : query.trim() ? (
        <ul className="results">
          {results.map((path, i) => (
            <li key={path} id={`match-${i}`} className={i === selected ? "selected" : ""}>
              <button className="link" onClick={() => choose(path)}>{path}</button>
            </li>
          ))}
          {!results.length && <li className="muted">{matches?.query !== query ? "Searching…" : matches.error ?? "No matches"}</li>}
        </ul>
      ) : openPath ? (
        <div className="viewer">
          <div className="viewer-path">{openPath}</div>
          {file?.path !== openPath ? <div className="empty muted">Loading…</div>
            : file.error ? <div className="notice error">{file.error}</div>
            : <pre className="code">
                {file.content?.split("\n").map((line, i) => (
                  <div key={i} className="cl"><span className="ln">{i + 1}</span>{line || " "}</div>
                ))}
              </pre>}
        </div>
      ) : <div className="empty muted">Search the project, or click a file the partner touched.</div>}
    </div>
  );
}
