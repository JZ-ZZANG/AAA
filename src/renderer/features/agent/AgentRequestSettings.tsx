import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { AgentPreferences, PreviewMode, PreviewProtocol, ToolSpec } from "../../../../electron/agent/contracts.cjs";
import { agent } from "./profiles";
import { toolLabel } from "./references";

export function PromptField({ label, value, onChange }: {
  label: string; value: string; onChange: (value: string) => void;
}) {
  return <details className="agent-prompt-field">
    <summary>{label}</summary>
    <textarea aria-label={label} value={value} rows={8} spellCheck={false}
      onChange={(event) => onChange(event.target.value)} />
  </details>;
}

export function ToolSettings({ specs, defaults, onChange }: {
  specs: ToolSpec[]; defaults: ToolSpec[]; onChange: (value: ToolSpec[]) => void;
}) {
  const [raw, setRaw] = useState<Record<string, string>>({});
  function edit(index: number, patch: Partial<ToolSpec>) {
    onChange(specs.map((item, i) => i === index ? { ...item, ...patch } : item));
  }
  function parameters(index: number, text: string) {
    setRaw({ ...raw, [specs[index].id]: text });
    let schema: ToolSpec["parameters"] | null = null;
    try { schema = JSON.parse(text); } catch { /* 입력 중인 JSON은 그대로 유지 */ }
    edit(index, { parameters: schema });
  }
  function move(index: number, step: number) {
    const next = [...specs];
    next.splice(index + step, 0, ...next.splice(index, 1));
    onChange(next);
  }
  const allEnabled = specs.every((spec) => spec.enabled);
  return <section className="agent-setting-section">
    <header>
      <h2>도구 명세</h2>
      <button type="button" className="outline-button"
        onClick={() => onChange(specs.map((spec) => ({ ...spec, enabled: !allEnabled })))}>
        {allEnabled ? "전체 해제" : "전체 사용"}
      </button>
    </header>
    {specs.map((spec, index) => {
      const label = toolLabel(spec.id);
      const original = defaults.find((item) => item.id === spec.id);
      return <div key={spec.id} className="agent-tool-line">
        <label className="agent-tool-enabled">
          <input type="checkbox" checked={spec.enabled} aria-label={label + " 사용"}
            onChange={(event) => edit(index, { enabled: event.target.checked })} />
        </label>
        <details className="agent-prompt-field">
          <summary>{label}<small>{spec.name}</small></summary>
          <div className="agent-field-actions">
            <button type="button" disabled={!index} className="agent-icon" aria-label={label + " 위로"} onClick={() => move(index, -1)}>
              <ChevronUp size={15} />
            </button>
            <button type="button" disabled={index === specs.length - 1} className="agent-icon"
              aria-label={label + " 아래로"} onClick={() => move(index, 1)}><ChevronDown size={15} /></button>
          </div>
          <label>도구 이름<input type="text" maxLength={64} required pattern="[a-zA-Z0-9_\-]+" value={spec.name}
            onChange={(event) => edit(index, { name: event.target.value })} /></label>
          <label>설명<textarea rows={3} value={spec.description} onChange={(event) => edit(index, { description: event.target.value })} /></label>
          {Object.keys(original.parameters.properties).length > 0 && <label>매개변수 (JSON)<textarea className="agent-json" rows={12} spellCheck={false}
            value={raw[spec.id] ?? JSON.stringify(spec.parameters, null, 2)} onChange={(event) => parameters(index, event.target.value)} /></label>}
        </details>
      </div>;
    })}
  </section>;
}

export function RequestPreview({ draft, validation, mode, label = "전송 미리보기" }: {
  draft: AgentPreferences; validation: string; mode: PreviewMode; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [protocol, setProtocol] = useState<PreviewProtocol>("responses");
  const [withReferences, setWithReferences] = useState(false);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open || validation) return;
    let active = true;
    const timeout = window.setTimeout(() => {
      agent.preview(draft, protocol, mode, withReferences).then((json) => {
        if (!active) return;
        setPreview(json);
        setError("");
      }).catch((reason) => { if (active) setError(reason.message); });
    }, 150);
    return () => { active = false; window.clearTimeout(timeout); };
  }, [draft, mode, open, protocol, validation, withReferences]);

  return <details className="agent-prompt-field" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{label}<small>예시 JSON</small></summary>
    <div className="agent-fields">
      <select aria-label="요청 형식" value={protocol} onChange={(event) => setProtocol(event.target.value as PreviewProtocol)}>
        <option value="responses-gpt62">OpenAI Responses (GPT-6.2+)</option>
        <option value="responses">Responses</option><option value="chat">Chat Completions</option>
        <option value="messages">Claude Messages</option>
      </select>
      {mode !== "summary" && mode !== "decision" && <label className="agent-line">
        <input type="checkbox" checked={withReferences} onChange={(event) => setWithReferences(event.target.checked)} />
        참고 자료 포함
      </label>}
    </div>
    {validation || error ? <p className="error">{validation || error}</p> : <>
      <small className="agent-preview-note">예시 데이터는 실제 요청에 포함되지 않습니다.</small>
      <textarea className="agent-json" aria-label="예시 요청 본문" rows={20}
        readOnly spellCheck={false} value={preview} />
    </>}
  </details>;
}
