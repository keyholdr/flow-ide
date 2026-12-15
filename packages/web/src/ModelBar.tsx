import type { AgentSettings, AgentStatus } from "../../server/src/protocol";

export function ModelBar({ status, onChange }: { status: AgentStatus; onChange: (s: AgentSettings) => void }) {
  if (status.connection !== "ready" || !status.model) return null;
  const models = [...status.models];
  if (!models.some((m) => m.id === status.model)) {
    models.push({ id: status.model, name: status.model, description: "", tiers: [], efforts: [], defaultEffort: null });
  }
  const current = models.find((m) => m.id === status.model)!;
  const tiers = current.tiers;
  const efforts = current.efforts;

  return (
    <div className="model-bar">
      <select value={current.id} onChange={(e) => onChange({ model: e.target.value })} title="Model">
        {models.map((m) => (
          <option key={m.id} value={m.id} title={m.description}>
            {m.name}
          </option>
        ))}
      </select>
      {tiers.length > 0 && (
        <select value={status.serviceTier ?? ""} onChange={(e) => onChange({ tier: e.target.value || null })} title="Speed">
          <option value="">Standard</option>
          {tiers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      )}
      {efforts.length > 0 && (
        <select value={status.effort ?? current.defaultEffort ?? ""} onChange={(e) => onChange({ effort: e.target.value || null })} title="Reasoning effort">
          <option value={current.defaultEffort ?? ""}>{current.defaultEffort ? `${current.defaultEffort} (default)` : "default effort"}</option>
          {efforts
            .filter((x) => x !== current.defaultEffort)
            .map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
        </select>
      )}
    </div>
  );
}
