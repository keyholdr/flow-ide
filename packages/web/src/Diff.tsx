export function Diff({ diff }: { diff: string }) {
  const lines = diff.replace(/\n$/, "").split("\n");
  return (
    <pre className="diff">
      {lines.map((line, i) => {
        let cls = "ctx";
        if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")) cls = "meta";
        else if (line.startsWith("@@")) cls = "hunk";
        else if (line.startsWith("+")) cls = "add";
        else if (line.startsWith("-")) cls = "del";
        return (
          <div key={i} className={`dl ${cls}`}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

/** Split a multi-file unified diff into per-file sections. */
export function splitDiff(diff: string): { path: string; diff: string }[] {
  const out: { path: string; diff: string }[] = [];
  let cur: { path: string; lines: string[] } | null = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      if (cur) out.push({ path: cur.path, diff: cur.lines.join("\n") });
      const m = / b\/(.+)$/.exec(line);
      cur = { path: m?.[1] ?? line, lines: [line] };
      continue;
    }
    if (!cur) {
      if (line.startsWith("--- ") || line.startsWith("+++ ")) {
        cur = { path: "", lines: [] };
      } else continue;
    }
    if (line.startsWith("+++ ") && !cur.path) cur.path = line.slice(4).replace(/^b\//, "");
    cur.lines.push(line);
  }
  if (cur) out.push({ path: cur.path, diff: cur.lines.join("\n") });
  return out.filter((f) => f.diff.trim());
}
