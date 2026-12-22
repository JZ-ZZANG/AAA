import { useEffect, useState } from "react";
import type { AgentPreferenceOptions, AgentPreferences } from "../../../../electron/agent/contracts.cjs";
import { agent } from "./profiles";
import { PromptField, RequestPreview, ToolSettings } from "./AgentRequestSettings";

const numberLabels = {
  recentTurns: "최근 대화 (턴)",
  decisionTurns: "판단용 최근 대화 (턴)",
  summaryInterval: "요약 주기 (턴)",
  recentChars: "최근 원문 상한 (자, 0은 무제한)",
  summaryInputChars: "요약할 원문 상한 (자, 0은 무제한)",
  summaryChars: "요약 길이 상한 (자, 0은 무제한)"
};
const promptLabels = {
  commonPrompt: "공통 지침",
  decisionPrompt: "판단 모델 지침",
  systemPrompt: "도구 선택 지침",
  answerPrompt: "조회 후 답변 지침",
  summaryPrompt: "대화 요약 지침"
};

export function AgentContextSettings({ separateDecision, hasClaude }: { separateDecision: boolean; hasClaude: boolean }) {
  const [options, setOptions] = useState<AgentPreferenceOptions | null>(null);
  const [draft, setDraft] = useState<AgentPreferences | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    agent.preferences().then((data) => {
      if (active) { setOptions(data); setDraft(data.current); }
    }).catch((reason) => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, []);

  if (!options || !draft) return error ? <p className="error">{error}</p> : null;
  const { current, defaults, ranges } = options;
  const hasTools = draft.toolSpecs.some((spec) => spec.enabled);
  const dirty = JSON.stringify(draft) !== JSON.stringify(current);
  const invalidNumber = (Object.keys(numberLabels) as (keyof typeof numberLabels)[]).find((key) =>
    !Number.isSafeInteger(draft[key]) || draft[key] < ranges[key].min || draft[key] > ranges[key].max);
  const emptyPrompt = (Object.keys(promptLabels) as (keyof typeof promptLabels)[]).find((key) =>
    key !== "commonPrompt" && !draft[key].trim() && (key === "summaryPrompt" || key === "decisionPrompt" || !draft.commonPrompt.trim()));
  const invalidTool = draft.toolSpecs.find((spec) => !spec.parameters || !spec.name.trim() || !spec.description.trim());
  const validation = invalidNumber ? numberLabels[invalidNumber] + " 설정 범위 초과" :
    emptyPrompt ? promptLabels[emptyPrompt] + " 누락" : invalidTool ? invalidTool.id + " · 도구 명세 오류" : "";

  function change(patch: Partial<AgentPreferences>) {
    setDraft({ ...draft, ...patch });
    setError("");
  }

  async function save() {
    if (busy || !dirty || validation) return;
    setBusy(true);
    try {
      const saved = await agent.savePreferences(draft);
      setOptions({ ...options, current: saved });
      setDraft(saved);
      setError("");
    } catch (reason) { setError(reason.message); }
    finally { setBusy(false); }
  }

  function numberField(key: keyof typeof numberLabels) {
    const { min, max } = ranges[key];
    return <label>{numberLabels[key]}
      <input type="number" min={min} max={max} step={1} required value={Number.isNaN(draft[key]) ? "" : draft[key]}
        onChange={(event) => change({ [key]: event.target.valueAsNumber })} />
    </label>;
  }

  function promptField(key: keyof typeof promptLabels) {
    return <PromptField label={promptLabels[key]} value={draft[key]}
      onChange={(value) => change({ [key]: value })} />;
  }

  return <section className="agent-context-settings">
    <fieldset disabled={busy}>
      <section className="agent-setting-section">
        <h2>대화 컨텍스트</h2>
        <div className="agent-fields">{numberField("recentTurns")}{numberField("recentChars")}</div>
        <label className="agent-line">
          <input type="checkbox" checked={draft.autoReduceContext} onChange={(event) => change({ autoReduceContext: event.target.checked })} />
          입력 한도 초과 시 이전 대화 자동 축소 <small>1턴씩 · 최대 3회 재시도</small>
        </label>
        <label className="agent-line">
          <input type="checkbox" checked={draft.autoSummary} onChange={(event) => change({ autoSummary: event.target.checked })} />
          이전 대화 자동 요약
        </label>
        {(draft.autoSummary || invalidNumber?.startsWith("summary")) &&
          <div className="agent-fields">{numberField("summaryInterval")}{numberField("summaryInputChars")}{numberField("summaryChars")}</div>}
        {promptField("summaryPrompt")}
        <RequestPreview mode="summary" label="요약 요청 미리보기" draft={draft} validation={validation} />
      </section>
      <section className="agent-setting-section">
        <h2>대화 요청 공통</h2>
        <p>{draft.autoSummary && "이전 대화 요약 + "}{draft.recentTurns > 0 && "최근 대화 + "}현재 질문 + 선택한 참고 자료</p>
        {promptField("commonPrompt")}
        {hasClaude && <label className="agent-line">
          <input type="checkbox" checked={draft.claudePromptCache}
            onChange={(event) => change({ claudePromptCache: event.target.checked })} />
          Claude 고정 지침·도구 캐시 <small>5분 · 쓰기 추가 과금</small>
        </label>}
        <RequestPreview mode="noTools" label="바로 답변 미리보기" draft={draft} validation={validation} />
      </section>
      <section className="agent-setting-section">
        <h2>{separateDecision ? "1차 요청 · 작품 조회 판단" : "1차 요청 · 도구 선택 또는 바로 답변"}</h2>
        {separateDecision && <p>판단 모델 지침 + 판단용 최근 대화 + 현재 질문 + 도구 명세</p>}
        {(separateDecision || invalidNumber === "decisionTurns" || emptyPrompt === "decisionPrompt") && <>
          <div className="agent-fields">{numberField("decisionTurns")}</div>
          {promptField("decisionPrompt")}
          {hasTools && <RequestPreview mode="decision" draft={draft} validation={validation} />}
        </>}
        {(!separateDecision || emptyPrompt === "systemPrompt") && <>
          <p>공통 지침 + 도구 선택 지침 + 대화 원문 + 도구 명세</p>
          {promptField("systemPrompt")}
          {hasTools && <RequestPreview mode="chat" draft={draft} validation={validation} />}
        </>}
      </section>
      <section className="agent-setting-section">
        <h2>2차 이후 · 조회 결과로 답변 생성</h2>
        <p>공통 지침 + 조회 후 답변 지침 + 대화 원문{!separateDecision && " + 도구 호출 기록"} + 조회 결과{draft.allowFollowupTools && " + 도구 명세"}</p>
        <label className="agent-line agent-followup">
          <input type="checkbox" checked={draft.allowFollowupTools}
            onChange={(event) => change({ allowFollowupTools: event.target.checked })} />
          추가 조회 허용 {draft.allowFollowupTools && <small>1차 요청과 동일한 도구 사용</small>}
        </label>
        {promptField("answerPrompt")}
        {hasTools && <RequestPreview mode={separateDecision ? "decisionResult" : "toolResult"} draft={draft} validation={validation} />}
      </section>
      <ToolSettings specs={draft.toolSpecs} defaults={defaults.toolSpecs} onChange={(toolSpecs) => change({ toolSpecs })} />
    </fieldset>
    <footer>
      {(validation || error) && <span className="error" role="alert">{validation || error}</span>}
      <button className="primary-button" disabled={busy || !dirty || !!validation} onClick={save}>
        {busy ? "저장 중…" : "설정 저장"}
      </button>
    </footer>
  </section>;
}
