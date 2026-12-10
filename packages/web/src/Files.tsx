import { useEffect, useRef, useState } from "react";
import type { Flow } from "./store";

/** Search and read files on the box while the partner works. Read-only on purpose: the partner edits. */
export function Files({ flow, openPath, onOpen }: { flow: Flow; openPath: string | null; onOpen: (p: string) => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<string[]>([]);
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!openPath) inputRef.current?.focus();
  }, [openPath]);

  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      flow
        .request<string[]>({ type: "fs/search", query })
        .then((r) => live && setResults(r))
        .catch(() => live && setResults([]));
    }, 80);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  useEffect(() => {
    if (!openPath) return;
    setContent(null);
    setError(null);
    flow
      .request<string>({ type: "fs/read", path: openPath })
      .then(setContent)
      .catch((e) => setError(e.message));
  }, [openPath]);

  return (
    <div className="files-panel">
      <input
        ref={inputRef}
        className="search"
        placeholder="Find a file…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && results[0]) {
            onOpen(results[0]);
            setQuery("");
          }
        }}
      />
      {query && (
        <ul className="results">
          {results.map((r) => (
            <li
              key={r}
              onClick={() => {
                onOpen(r);
                setQuery("");
              }}
            >
              {r}
            </li>
          ))}
          {results.length === 0 && <li className="muted">No matches</li>}
        </ul>
      )}
      {!query && openPath && (
        <div className="viewer">
          <div className="viewer-path">{openPath}</div>
          {error && <div className="notice error">{error}</div>}
          {content !== null && (
            <pre className="code">
              {content.split("\n").map((l, i) => (
                <div key={i} className="cl">
                  <span className="ln">{i + 1}</span>
                  {l || " "}
                </div>
              ))}
            </pre>
          )}
        </div>
      )}
      {!query && !openPath && <div className="empty muted">Search the project, or click a file the partner touched.</div>}
    </div>
  );
}
