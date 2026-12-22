import { useLayoutEffect, useRef, useState } from "react";
import { ChevronRight, Plus, RefreshCw, SlidersHorizontal, Trash2, X } from "lucide-react";
import type { AgentProfile, AuxiliaryRole, ProfileModel, ProviderPreset } from "../../../../electron/agent/contracts.cjs";
import { DeleteConfirmModal } from "../../components/Shell";
import { agent, profilesChanged, useProfiles } from "./profiles";
import { addressError, modelError } from "./profileValidation";
import { AgentContextSettings } from "./AgentContextSettings";

const roleLabels = { default: "기본 모델", decision: "판단 모델", summary: "요약 모델" };
type ModelRole = "default" | AuxiliaryRole;

export function AgentSettings() {
  const { profiles, presets, defaultModel, roleModels, error } = useProfiles();
  const [role, setRole] = useState<ModelRole>("default");
  const [selectionError, setSelectionError] = useState("");
  const assignments = { default: defaultModel, ...roleModels };
  const selected = assignments[role];
  const [providerId, setProviderId] = useState("");
  const [editing, setEditing] = useState<{ preset: ProviderPreset; profile?: AgentProfile; initialName: string } | null>(null);
  const [configuring, setConfiguring] = useState<{ profile: AgentProfile; model: ProfileModel } | null>(null);
  const enabledModels = profiles.flatMap((profile) =>
    profile.models.filter((model) => model.enabled).map((model) => ({ profile, model }))
  );

  async function selectModel(choice: { profile: AgentProfile; model: ProfileModel } | null) {
    setSelectionError("");
    try {
      if (role !== "default") {
        await agent.setRoleModel(role, choice ? { profileId: choice.profile.id, modelId: choice.model.id } : null);
      } else if (choice) await agent.setDefaultModel(choice.profile.id, choice.model.id);
      else await agent.clearDefaultModel();
      window.dispatchEvent(new Event(profilesChanged));
    } catch (reason) { setSelectionError(reason.message); }
  }

  function openEditor(providerId: string, profile?: AgentProfile) {
    const preset = presets.find((item) => item.id === providerId);
    if (!preset) return;
    let initialName = preset.name;
    for (let i = 2; profiles.some((item) => item.name === initialName); i++) initialName = preset.name + " " + i;
    setEditing({ preset, profile, initialName });
  }

  return <section className="agent-settings">
    <section className="agent-usage-notice" aria-labelledby="agent-usage-notice-title">
      <h2 id="agent-usage-notice-title">AI 에이전트 사용 시 주의사항</h2>
      <p>AI 에이전트 사용 시 대화 내용과 작품 정보가 선택한 API 제공사에 전송될 수 있습니다.</p>
      <dl>
        <dt>데이터 보호</dt>
        <dd>제공사별 데이터 보관 및 AI 학습 활용 정책을 확인하고, 필요한 보호 설정을 직접 관리해야 합니다.</dd>
        <dt>API 키 보안</dt>
        <dd>AAA는 Windows의 DPAPI를 이용해 API 키를 암호화하여 로컬에 저장하며, 백업 파일에 포함하지 않습니다.
          API 키는 사용자가 지정한 API 제공사의 인증 목적으로만 전송됩니다.
          다만 키 유출 방지를 위해 개인적인 보안 관리가 필요합니다.</dd>
        <dt>사용 요금</dt>
        <dd>API 호출에 따른 비용이 발생할 수 있으므로 제공사별 요금 정책과 사용 한도를 확인해야 합니다.</dd>
      </dl>
    </section>
    <section className="agent-setting-section">
      <header className="agent-profiles-heading">
        <h2>연결 프로필</h2>
        <select aria-label="프로필을 추가할 제공사 선택" value={providerId} disabled={!presets.length}
          onChange={(event) => setProviderId(event.target.value)}>
          <option value="" disabled>제공사 선택</option>
          {presets.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
        </select>
        <button type="button" className="outline-button" disabled={!providerId} onClick={() => openEditor(providerId)}>
          <Plus size={15} /> 프로필 추가
        </button>
      </header>
      {error && <p className="error">{error}</p>}
      {profiles.map((profile) => {
        const provider = presets.find((preset) => preset.id === profile.providerId)?.name ?? profile.providerId;
        const count = profile.models.filter((model) => model.enabled).length;
        return <button key={profile.id} type="button" className="agent-profile-row" onClick={() => openEditor(profile.providerId, profile)}>
          <span>{profile.name}{profile.name !== provider && <small> · {provider}</small>}</span>
          <small>{profile.needsAddressReview ? "주소 확인 필요" : profile.hasKey ? "키 등록됨" : "키 없음"} · {profile.checkedAt ? "목록 확인됨" : "수동 등록"} · 모델 {count}개 사용</small>
          <ChevronRight size={16} />
        </button>;
      })}
    </section>
    {enabledModels.length > 0 && <section className="agent-setting-section">
      <div className="agent-model-roles" role="group" aria-label="모델 역할">
        {(Object.keys(roleLabels) as ModelRole[]).map((key) => {
          const item = assignments[key];
          const name = item ? profiles.find((profile) => profile.id === item.profileId)?.name + " · " + item.modelId
            : key === "default" ? "미설정" : "현재 대화 모델";
          return <button key={key} type="button" aria-pressed={role === key} title={name}
            onClick={() => { setRole(key); setSelectionError(""); }}>
            <span>{roleLabels[key]}</span><small>{name}</small>
          </button>;
        })}
      </div>
      {selectionError && <p className="error">{selectionError}</p>}
      <div key={role} className="agent-default-models" role="group" aria-label={roleLabels[role]}>
        <div>
          <label>
            <input type="radio" name="agent-role-model" checked={selected === null}
              onChange={() => selectModel(null)} />
            <span>{role === "default" ? "미설정" : "현재 대화 모델"}</span>
          </label>
        </div>
        {enabledModels.map(({ profile, model }) => (
          <div key={profile.id + ":" + model.id}>
            <label title={profile.name + " · " + model.id}>
              <input type="radio" name="agent-role-model"
                checked={selected?.profileId === profile.id && selected.modelId === model.id}
                onChange={() => selectModel({ profile, model })} />
              <span>{model.id}</span>
              <small>{profile.name}</small>
            </label>
            {(model.outputLimit !== false || model.temperature || model.reasoningLevels.length > 0) && (
              <button type="button" className="agent-icon" title="모델 설정"
                aria-label={profile.name + " · " + model.id + " 설정"} onClick={() => setConfiguring({ profile, model })}>
                <SlidersHorizontal size={15} />
              </button>
            )}
          </div>
        ))}
      </div>
    </section>}
    <AgentContextSettings separateDecision={!!roleModels.decision} hasClaude={profiles.some((profile) => profile.providerId === "anthropic")} />
    {editing && <ProfileEditor {...editing} close={() => setEditing(null)} />}
    {configuring && <ModelEditor {...configuring} preset={presets.find((item) => item.id === configuring.profile.providerId)}
      close={() => setConfiguring(null)} />}
  </section>;
}

function useEditorDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  return dialog;
}

function ModelEditor({ preset, profile, model, close }: {
  preset: ProviderPreset; profile: AgentProfile; model: ProfileModel; close: () => void;
}) {
  const dialog = useEditorDialog();
  const [options, setOptions] = useState(model.options);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const minTokens = preset.protocol === "responses" ? 16 : 1;
  const showTemperature = model.temperature && (!model.temperatureRequiresNone || options.reasoningLevel === "none");
  const draft = { ...model, options: { ...options, temperature: showTemperature ? options.temperature : undefined } };
  const validation = modelError(draft, minTokens);

  async function save() {
    if (busy || validation) return;
    const invalid = dialog.current.querySelector<HTMLInputElement>("input:invalid");
    if (invalid) {
      invalid.focus();
      return setError(invalid.labels[0].textContent.trim() + " 입력 오류");
    }
    setBusy(true);
    try {
      await agent.save({ ...profile, models: profile.models.map((item) => item.id === model.id ? draft : item) }, false);
      window.dispatchEvent(new Event(profilesChanged));
      close();
    } catch (reason) { setError(reason.message); setBusy(false); }
  }

  return <dialog ref={dialog} className="agent-profile-dialog agent-model-dialog" aria-labelledby="model-dialog-title" closedby="any"
    onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}
    onKeyDown={(event) => event.stopPropagation()}>
    <header>
      <h2 id="model-dialog-title">{model.id} <small>· {profile.name}</small></h2>
      <button className="agent-icon" aria-label="모델 설정 닫기" onClick={close} disabled={busy}><X size={18} /></button>
    </header>
    <div className="agent-profile-body">
      <fieldset disabled={busy} onChange={() => setError("")}>
        {model.reasoningLevels.length > 0 && <label>추론 강도
          <select value={options.reasoningLevel ?? ""} onChange={(event) => setOptions({ ...options, reasoningLevel: event.target.value || undefined })}>
            <option value="">자동</option>
            {model.reasoningLevels.map((level) => <option key={level}>{level}</option>)}
          </select>
        </label>}
        {model.outputLimit !== false && <label>최대 출력 토큰
          <input type="number" min={minTokens} max={model.maxOutputTokens ?? Number.MAX_SAFE_INTEGER} step="1"
            placeholder={preset.protocol === "messages" ? "4096" : "자동"} value={options.maxOutputTokens ?? ""}
            onChange={(event) => setOptions({ ...options, maxOutputTokens: event.target.value ? Number(event.target.value) : undefined })} />
        </label>}
        {showTemperature && <label>Temperature
          <input type="number" min="0" max={model.maxTemperature ?? 2} step="any" placeholder="자동" value={options.temperature ?? ""}
            onChange={(event) => setOptions({ ...options, temperature: event.target.value ? Number(event.target.value) : undefined })} />
        </label>}
      </fieldset>
    </div>
    <footer className="agent-save">
      {(validation || error) && <p className="error" role="alert">{validation || error}</p>}
      <button className="primary-button" disabled={busy || !!validation} onClick={save}>설정 저장</button>
    </footer>
  </dialog>;
}

function ProfileEditor({ preset, profile, initialName, close }: { preset: ProviderPreset; profile?: AgentProfile; initialName: string; close: () => void }) {
  const dialog = useEditorDialog();
  const [saved, setSaved] = useState(profile);
  const [name, setName] = useState(profile?.name ?? initialName);
  const [baseUrl, setBaseUrl] = useState(profile?.baseUrl ?? preset.baseUrl);
  const [key, setKey] = useState("");
  const [models, setModels] = useState(profile?.models ?? []);
  const [manualId, setManualId] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const needsLookup = !saved || !!key.trim();

  async function save() {
    if (busy) return;
    if (!name.trim()) return setError("프로필 이름 누락");
    if (!preset.keyOptional && !saved?.hasKey && !key.trim()) return setError("API 키 누락");
    const invalidAddress = addressError(preset, baseUrl);
    if (invalidAddress) return setError(invalidAddress);
    setError(""); setBusy(true);
    try {
      const next = await agent.save({
        id: saved?.id, revision: saved?.revision, name, baseUrl, apiKey: key, providerId: preset.id, models,
        addressReviewed: saved?.needsAddressReview
      }, false);
      window.dispatchEvent(new Event(profilesChanged));
      if (!needsLookup) return close();
      setSaved(next); setModels(next.models);
      setName(next.name); setBaseUrl(next.baseUrl); setKey("");
      if (!next.checkedAt) setError("목록 조회 실패");
    } catch (reason) { setError(reason.message); }
    finally { setBusy(false); }
  }

  async function refreshModels() {
    if (!saved || busy) return;
    setError(""); setBusy(true);
    try {
      const next = await agent.save(saved, true);
      const edits = new Map(models.map((item) => [item.id, item]));
      const refreshed = next.models.filter((item) => !item.manual).map((item) => {
        const draft = edits.get(item.id);
        edits.delete(item.id);
        return draft ? { ...item, enabled: draft.enabled } : item;
      });
      setModels([...refreshed, ...Array.from(edits.values()).filter((item) => item.manual)]);
      setSaved(next);
      window.dispatchEvent(new Event(profilesChanged));
    } catch (reason) { setError(reason.message); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!saved || busy) return;
    setBusy(true);
    try {
      await agent.remove(saved.id);
      window.dispatchEvent(new Event(profilesChanged));
      close();
    } catch (reason) { setError(reason.message); setBusy(false); setConfirmDelete(false); }
  }

  function update(id: string, changes: Partial<ProfileModel>) {
    setModels((items) => items.map((item) => item.id === id ? { ...item, ...changes } : item));
  }

  function addManual() {
    const id = manualId.trim();
    if (!id) return;
    if (/[\x00-\x1f]/.test(id)) return setError("모델 ID 형식 오류");
    setError("");
    if (models.some((item) => item.id === id)) update(id, { enabled: true });
    else setModels([{ id, enabled: true, manual: true, options: {}, temperature: preset.protocol === "chat", reasoningLevels: [] }, ...models]);
    setManualId("");
  }

  return <dialog ref={dialog} className="agent-profile-dialog" aria-labelledby="profile-dialog-title" closedby="any"
    onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}
    onKeyDown={(event) => event.stopPropagation()}>
    <header>
      <h2 id="profile-dialog-title">{preset.name} · 프로필 {saved ? "편집" : "추가"}</h2>
      <button className="agent-icon" aria-label="프로필 창 닫기" onClick={close} disabled={busy}><X size={18} /></button>
    </header>
    <div className="agent-profile-body">
      <fieldset disabled={busy} onChange={() => setError("")}>
        <div className="agent-fields">
          <label>프로필 이름<input required value={name} onChange={(event) => setName(event.target.value)} /></label>
          <label>API 키{preset.keyOptional && " (선택)"}<input type="password" required={!preset.keyOptional && !saved?.hasKey} autoComplete="new-password" value={key}
            placeholder={saved?.hasKey ? "등록됨 · 변경할 때만 입력" : "API 키 입력"} onChange={(event) => setKey(event.target.value)} /></label>
        </div>
        {preset.editableUrl ? <label>API 기본 주소<input type="url" required readOnly={!!saved} placeholder="https://example.com/v1" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />
          {saved && <small>{saved.needsAddressReview ? "복구한 주소 확인 후 설정 저장" : "다른 주소는 새 프로필로 등록"}</small>}</label>
          : <small>{preset.baseUrl}</small>}
        {(saved || preset.editableUrl) && <>
          <div className="agent-line">
            <h3>사용 모델 · {models.filter((item) => item.enabled).length} / {models.length}</h3>
            {!needsLookup && <button type="button" className="agent-icon" aria-label="갱신" title="갱신" onClick={refreshModels}>
              <RefreshCw size={15} />
            </button>}
          </div>
          <div className="agent-line">
            <input aria-label="모델 ID 직접 입력" placeholder="모델 ID 직접 입력" maxLength={512} value={manualId} onChange={(event) => setManualId(event.target.value)} />
            <button className="outline-button" disabled={!manualId.trim()} onClick={addManual}>추가</button>
          </div>
          {!!models.length && <div className="agent-model-list">
            {models.map((item) => <header className="agent-model" key={item.id}>
              <label><input type="checkbox" checked={item.enabled} onChange={(event) => update(item.id, { enabled: event.target.checked })} />{item.id}</label>
              {item.manual && <button className="agent-icon" aria-label="수동 모델 삭제" onClick={() => setModels(models.filter((model) => model !== item))}><Trash2 size={15} /></button>}
            </header>)}
          </div>}
        </>}
      </fieldset>
    </div>
    <footer className="agent-save">
      {error && <p className="error" role="alert">{error}</p>}
      {saved && <button className="text-button" disabled={busy} onClick={() => setConfirmDelete(true)}>
        <Trash2 size={15} /> 프로필 삭제
      </button>}
      <button className="primary-button" disabled={busy} onClick={save}>{busy ? "처리 중…" : needsLookup ? "저장 및 모델 조회" : "설정 저장"}</button>
    </footer>
    {confirmDelete && saved && <DeleteConfirmModal title="프로필 삭제" target={saved.name} busy={busy}
      onClose={() => setConfirmDelete(false)} onConfirm={remove} />}
  </dialog>;
}
