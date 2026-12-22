import type { DatabaseSync } from "node:sqlite";
import type { AgentProfile, AuxiliaryRole, GenerationOptions, ModelControls, ModelSelection, ProfileInput, ProfileModel, ProviderPreset } from "./contracts.cjs";

const { randomUUID } = require("node:crypto");
const { modelControls, reportedControls } = require(__filename.endsWith(".cts") ? "./model-controls.cts" : "./model-controls.cjs");
const { AgentIssue, apiFailure, httpFailure, systemFailure } = require(__filename.endsWith(".cts") ? "./errors.cts" : "./errors.cjs");

const presets: ProviderPreset[] = [
  { id: "openai", name: "OpenAI", protocol: "responses", baseUrl: "https://api.openai.com/v1" },
  { id: "google", name: "Google Gemini", protocol: "chat", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { id: "anthropic", name: "Anthropic", protocol: "messages", baseUrl: "https://api.anthropic.com/v1" },
  { id: "deepseek", name: "DeepSeek", protocol: "chat", baseUrl: "https://api.deepseek.com" },
  { id: "xai", name: "xAI (Grok)", protocol: "chat", baseUrl: "https://api.grok.com/v1" },
  { id: "openrouter", name: "OpenRouter", protocol: "chat", baseUrl: "https://openrouter.ai/api/v1" },
  { id: "ollama", name: "Ollama Local", protocol: "chat", baseUrl: "http://localhost:11434/v1", local: true, editableUrl: true, keyOptional: true },
  { id: "ollama-cloud", name: "Ollama Cloud", protocol: "chat", baseUrl: "https://ollama.com/v1" },
  { id: "lmstudio", name: "LM Studio", protocol: "chat", baseUrl: "http://localhost:1234/v1", local: true, editableUrl: true, keyOptional: true },
  { id: "custom", name: "사용자 지정 · Chat Completions", protocol: "chat", baseUrl: "", editableUrl: true, keyOptional: true },
  { id: "custom-responses", name: "사용자 지정 · Responses", protocol: "responses", baseUrl: "", editableUrl: true, keyOptional: true }
];

function presetFor(id: string) {
  const preset = presets.find((item) => item.id === id);
  if (!preset) throw new AgentIssue("미지원 제공사");
  return preset;
}

function address(preset: ProviderPreset, input: string) {
  if (!preset.editableUrl) return preset.baseUrl;
  if (!URL.canParse(input)) throw new AgentIssue("API 기본 주소 형식 오류");
  const url = new URL(input);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (preset.local && !local) throw new AgentIssue("API 기본 주소 오류 (로컬 주소만 허용)");
  if (url.username || url.password || url.search || url.hash) throw new AgentIssue("API 기본 주소 오류 (인증 정보·쿼리·프래그먼트 제외)");
  if (!(url.protocol === "https:" || (local && url.protocol === "http:"))) throw new AgentIssue("API 기본 주소 오류 (HTTPS 필요)");
  return url.href.replace(/\/+$/, "");
}

function modelSettings(preset: ProviderPreset, id: string, saved?: ProfileInput["models"][number], reported?: Partial<ModelControls>): ProfileModel {
  const controls: ModelControls = { ...modelControls(preset, id), ...reported };
  const { maxOutputTokens, temperature: value, reasoningLevel } = saved?.options || {};
  const options: GenerationOptions = {};
  if (controls.outputLimit !== false && maxOutputTokens != null) {
    if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < (preset.protocol === "responses" ? 16 : 1)
      || maxOutputTokens > (controls.maxOutputTokens ?? Number.MAX_SAFE_INTEGER)) {
      throw new AgentIssue("최대 출력 토큰 설정 범위 초과");
    }
    options.maxOutputTokens = maxOutputTokens;
  }
  if (controls.reasoningLevels.includes(reasoningLevel)) options.reasoningLevel = reasoningLevel;
  if (controls.temperature && (!controls.temperatureRequiresNone || options.reasoningLevel === "none") && value != null) {
    if (!Number.isFinite(value) || value < 0 || value > (controls.maxTemperature ?? 2)) throw new AgentIssue("Temperature 설정 범위 초과");
    options.temperature = value;
  }
  return { id, enabled: saved?.enabled === true, manual: saved?.manual === true, options, ...controls, ...(reported ? { reported } : {}) };
}

function readProfile(json: string): AgentProfile {
  const profile: AgentProfile = JSON.parse(json);
  const preset = presetFor(profile.providerId);
  profile.models = profile.models.map((item) => modelSettings(preset, item.id, item, item.reported));
  return profile;
}

function modelId(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 512 || /[\x00-\x1f]/.test(value)) {
    throw new AgentIssue("모델 ID 형식 오류");
  }
  return value.trim();
}

type ProfileBackup = {
  profiles: (Pick<AgentProfile, "id" | "name" | "providerId" | "baseUrl" | "checkedAt"> & {
    models: Pick<ProfileModel, "id" | "enabled" | "manual" | "options" | "reported">[];
  })[];
  defaultModel: ModelSelection | null;
  roleModels: Record<AuxiliaryRole, ModelSelection | null>;
};

// 모델 목록 조회로 얻은 옵션 중 실제로 사용하는 항목만 백업과 복구에 허용한다.
function portableControls(provider: string, value?: Partial<ModelControls>): Partial<ModelControls> | undefined {
  if (!value || (provider !== "anthropic" && provider !== "openrouter")) return undefined;
  const result: Partial<ModelControls> = {};
  if (Array.isArray(value.reasoningLevels)) {
    const levels = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
    result.reasoningLevels = levels.filter((level) => value.reasoningLevels.includes(level));
  }
  if (Number.isSafeInteger(value.maxOutputTokens) && value.maxOutputTokens > 0) result.maxOutputTokens = value.maxOutputTokens;
  if (provider === "openrouter") {
    if (typeof value.temperature === "boolean") result.temperature = value.temperature;
    if (typeof value.outputLimit === "boolean") result.outputLimit = value.outputLimit;
  }
  return result;
}

function headers(preset: ProviderPreset, key: string): Record<string, string> {
  if (preset.protocol === "messages") return { "x-api-key": key, "anthropic-version": "2023-06-01" };
  return key ? { Authorization: "Bearer " + key } : {};
}

async function discover(preset: ProviderPreset, baseUrl: string, key: string, request: typeof fetch) {
  const created = new Map<string, number>();
  const reported = new Map<string, Partial<ModelControls>>();
  const cursors = new Set<string>();
  const signal = AbortSignal.timeout(20000);
  let page = "";
  do {
    const url = new URL(baseUrl + "/models");
    if (page) url.searchParams.set("after_id", page);
    const response = await request(url, { headers: headers(preset, key), signal, redirect: "error" })
      .catch((error) => { throw new AgentIssue(systemFailure("목록 조회 실패", error)); });
    if (!response.ok) throw new AgentIssue((await httpFailure(response, "목록 조회 실패")).message);
    const result: any = await response.json().catch((error) => { throw new AgentIssue(systemFailure("목록 조회 실패", error)); });
    if (result?.error) throw new AgentIssue(apiFailure(result.error, undefined, "목록 조회 실패").message);
    if (!Array.isArray(result?.data)) throw new AgentIssue("목록 조회 실패");
    for (const entry of result.data) {
      if (typeof entry?.id !== "string" || !entry.id.trim()) throw new AgentIssue("목록 조회 실패");
      const id = modelId(entry.id);
      if (/embedding|moderation|whisper|dall-e|(?:^|[-/])(tts|transcribe|audio|realtime|image|video|sora)(?:-|$)/i.test(id)) continue;
      if (preset.id === "openai" && !/^(gpt-|o\d|ft:)/.test(id)) continue;
      if (entry.architecture?.output_modalities && !entry.architecture.output_modalities.includes("text")) continue;
      created.set(id, Number.isFinite(entry.created) ? entry.created : 0);
      const controls = reportedControls(preset.id, entry);
      if (controls) reported.set(id, controls);
    }
    const next = preset.protocol === "messages" && result.has_more ? modelId(result.last_id) : "";
    if (next && cursors.has(next)) throw new AgentIssue("목록 조회 실패");
    cursors.add(next);
    page = next;
  } while (page);
  const ids = [...created.keys()];
  const names = new Intl.Collator("en", { numeric: true });
  if (preset.id === "openai") ids.sort((a, b) => created.get(b) - created.get(a) || names.compare(b, a));
  else ids.sort();
  return { ids, reported };
}

type Vault = Pick<typeof import("electron").safeStorage, "isAsyncEncryptionAvailable" | "encryptStringAsync" | "decryptStringAsync">;

class AgentProfiles {
  private db: DatabaseSync;
  private vault: Vault;
  private request: typeof fetch;

  constructor(db: DatabaseSync, vault: Vault, request = fetch) {
    this.db = db;
    this.vault = vault;
    this.request = request;
    db.exec(`
      CREATE TABLE IF NOT EXISTS agent.connection_profiles (
        id TEXT PRIMARY KEY, profile TEXT NOT NULL, secret BLOB
      );
      CREATE TABLE IF NOT EXISTS agent.default_model (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        profile_id TEXT NOT NULL REFERENCES connection_profiles(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS agent.role_models (
        role TEXT PRIMARY KEY CHECK(role IN ('decision', 'summary')),
        profile_id TEXT NOT NULL REFERENCES connection_profiles(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL
      );
      CREATE TRIGGER IF NOT EXISTS agent.clear_unavailable_roles AFTER UPDATE OF profile ON connection_profiles
      BEGIN
        DELETE FROM role_models WHERE profile_id = NEW.id AND NOT EXISTS (
          SELECT 1 FROM json_each(NEW.profile, '$.models')
          WHERE json_extract(value, '$.id') = role_models.model_id AND json_extract(value, '$.enabled') = 1
        );
      END;
      CREATE TRIGGER IF NOT EXISTS agent.clear_unavailable_default AFTER UPDATE OF profile ON connection_profiles
      BEGIN
        DELETE FROM default_model WHERE profile_id = NEW.id AND NOT EXISTS (
          SELECT 1 FROM json_each(NEW.profile, '$.models')
          WHERE json_extract(value, '$.id') = default_model.model_id AND json_extract(value, '$.enabled') = 1
        );
      END;
    `);
  }

  list() {
    const rows = this.db.prepare("SELECT profile FROM agent.connection_profiles ORDER BY rowid").all();
    const saved = this.db.prepare("SELECT profile_id, model_id FROM agent.default_model WHERE id = 1").get();
    return {
      presets,
      roleModels: this.roleModels(),
      profiles: rows.map((row) => readProfile(String(row.profile))),
      defaultModel: saved ? { profileId: String(saved.profile_id), modelId: String(saved.model_id) } : null
    };
  }

  backup(): ProfileBackup {
    const { profiles, defaultModel, roleModels } = this.list();
    const selection = (item: ModelSelection | null) => item && { profileId: item.profileId, modelId: item.modelId };
    return {
      profiles: profiles.map(({ id, providerId, name, baseUrl, checkedAt, models }) => ({
        id, providerId, name, baseUrl, checkedAt,
        models: models.map((item) => ({
          id: item.id, enabled: item.enabled, manual: item.manual, options: item.options,
          reported: portableControls(providerId, item.reported)
        }))
      })),
      defaultModel, roleModels: { decision: selection(roleModels.decision), summary: selection(roleModels.summary) }
    };
  }

  // 설정 복구 트랜잭션에서만 실행한다. secret 열은 백업에서 읽거나 갱신하지 않는다.
  restoreBackup(data: ProfileBackup) {
    if (!this.db.isTransaction) throw new AgentIssue("프로필 복구 트랜잭션 누락");
    if (!Array.isArray(data?.profiles) || !data.roleModels) throw new AgentIssue("연결 프로필 백업 형식 오류");
    const ids = new Set<string>();
    const existing = this.db.prepare("SELECT profile, secret IS NOT NULL AS hasKey FROM agent.connection_profiles WHERE id = ?");
    const write = this.db.prepare(`INSERT INTO agent.connection_profiles (id, profile) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET profile = excluded.profile`);
    for (const entry of data.profiles) {
      if (typeof entry?.id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(entry.id) ||
          ids.has(entry.id) || typeof entry.name !== "string" || !entry.name.trim() ||
          typeof entry.baseUrl !== "string" || !Array.isArray(entry.models)) throw new AgentIssue("연결 프로필 백업 형식 오류");
      ids.add(entry.id);
      const preset = presetFor(entry.providerId);
      const baseUrl = address(preset, entry.baseUrl);
      const row = existing.get(entry.id);
      const old = row && readProfile(String(row.profile));
      if (baseUrl !== entry.baseUrl || (old && (old.providerId !== preset.id || old.baseUrl !== baseUrl))) {
        throw new AgentIssue("연결 프로필 제공사·주소 불일치");
      }
      const modelIds = new Set<string>();
      const models = entry.models.map((item) => {
        const id = modelId(item?.id);
        if (modelIds.has(id) || typeof item.enabled !== "boolean") throw new AgentIssue("백업 모델 목록 오류");
        modelIds.add(id);
        return modelSettings(preset, id, item, portableControls(preset.id, item.reported));
      });
      const profile: AgentProfile = {
        id: entry.id, providerId: preset.id, name: entry.name.trim(), baseUrl, models,
        checkedAt: typeof entry.checkedAt === "string" ? entry.checkedAt : null,
        hasKey: !!row?.hasKey, revision: randomUUID(),
        ...((old ? old.needsAddressReview : preset.editableUrl && !preset.local) ? { needsAddressReview: true } : {})
      };
      write.run(profile.id, JSON.stringify(profile));
    }
    for (const item of [data.defaultModel, data.roleModels.decision, data.roleModels.summary]) {
      if (item !== null && (!ids.has(item?.profileId) || typeof item.modelId !== "string")) throw new AgentIssue("백업 모델 지정 오류");
    }
    if (data.defaultModel) this.setDefaultModel(data.defaultModel.profileId, data.defaultModel.modelId);
    else this.clearDefaultModel();
    this.setRoleModel("decision", data.roleModels.decision);
    this.setRoleModel("summary", data.roleModels.summary);
  }

  roleModels() {
    const roles: Record<AuxiliaryRole, (ModelSelection & { revision: string }) | null> = { decision: null, summary: null };
    const rows = this.db.prepare(`SELECT role, profile_id, model_id, json_extract(profile, '$.revision') AS revision
      FROM agent.role_models JOIN agent.connection_profiles ON profile_id = id`).all();
    for (const row of rows) {
      roles[row.role as AuxiliaryRole] = {
        profileId: String(row.profile_id), modelId: String(row.model_id), revision: String(row.revision)
      };
    }
    return roles;
  }

  private checkModel({ profileId, modelId }: ModelSelection) {
    const { profile } = this.get(profileId);
    if (!profile.models.some((item) => item.enabled && item.id === modelId)) {
      throw new AgentIssue("모델 미등록 또는 비활성화");
    }
  }

  setRoleModel(role: AuxiliaryRole, selection: ModelSelection | null) {
    if (role !== "decision" && role !== "summary") throw new AgentIssue("모델 역할 오류");
    if (selection === null) {
      this.db.prepare("DELETE FROM agent.role_models WHERE role = ?").run(role);
      return;
    }
    this.checkModel(selection);
    this.db.prepare("INSERT OR REPLACE INTO agent.role_models (role, profile_id, model_id) VALUES (?, ?, ?)")
      .run(role, selection.profileId, selection.modelId);
  }

  setDefaultModel(profileId: string, modelId: string) {
    this.checkModel({ profileId, modelId });
    this.db.prepare("INSERT OR REPLACE INTO agent.default_model (id, profile_id, model_id) VALUES (1, ?, ?)").run(profileId, modelId);
  }

  clearDefaultModel() {
    this.db.prepare("DELETE FROM agent.default_model WHERE id = 1").run();
  }

  private get(id: string) {
    const row = this.db.prepare("SELECT profile, secret FROM agent.connection_profiles WHERE id = ?").get(id);
    if (!row) throw new AgentIssue("프로필 없음");
    return { profile: readProfile(String(row.profile)), secret: row.secret as Uint8Array | null };
  }

  private async decrypt(secret: Uint8Array | null) {
    if (!secret) return "";
    try { return (await this.vault.decryptStringAsync(Buffer.from(secret))).result; }
    catch (error) { throw new AgentIssue(systemFailure("API 키 복호화 실패", error)); }
  }

  async save(input: ProfileInput, refresh: boolean) {
    const old = input.id ? this.get(input.id) : null;
    const preset = presetFor(input.providerId);
    const baseUrl = address(preset, input.baseUrl);
    const name = input.name.trim();
    if (!name) throw new AgentIssue("프로필 이름 누락");
    if (!Array.isArray(input.models)) throw new AgentIssue("모델 목록 형식 오류");
    if (old && old.profile.providerId !== preset.id) throw new AgentIssue("제공사 변경 불가");
    const changed = old?.profile.baseUrl !== baseUrl;
    const apiKey = input.apiKey?.trim() || "";
    if (changed && old) throw new AgentIssue("다른 주소는 새 프로필로 등록");
    if (old?.profile.needsAddressReview && input.addressReviewed !== true) throw new AgentIssue("복구한 프로필 주소 확인 및 저장 필요");
    if (!apiKey && !old?.secret && !preset.keyOptional) throw new AgentIssue("API 키 누락");
    let reported = new Map<string, Partial<ModelControls>>();
    for (const item of old?.profile.models ?? []) {
      if (item.reported) reported.set(item.id, item.reported);
    }
    const entries = new Map(input.models.map((item) => {
      const id = modelId(item.id);
      if (refresh || changed || apiKey) modelSettings(preset, id, item, reported.get(id));
      return [id, item] as const;
    }));
    let secret = old?.secret ?? null;
    if (apiKey) {
      if (!await this.vault.isAsyncEncryptionAvailable()) throw new AgentIssue("API 키 암호화 불가");
      try { secret = await this.vault.encryptStringAsync(apiKey); }
      catch (error) { throw new AgentIssue(systemFailure("API 키 암호화 실패", error)); }
    }
    let ids = old?.profile.models.filter((item) => !item.manual).map((item) => item.id) || [];
    let checkedAt = old?.profile.checkedAt ?? null;
    if (refresh || changed || apiKey) {
      const key = apiKey || await this.decrypt(secret);
      try {
        ({ ids, reported } = await discover(preset, baseUrl, key, this.request));
        checkedAt = new Date().toISOString();
      } catch (error) {
        if (!preset.editableUrl || refresh || !input.models.some((item) => item.manual)) throw error;
        ids = [];
        checkedAt = null;
      }
    }
    const models: ProfileModel[] = ids.map((id) => ({ ...modelSettings(preset, id, entries.get(id), reported.get(id)), manual: false }));
    for (const [id, item] of entries) {
      if (item.manual && !ids.includes(id)) models.push(modelSettings(preset, id, item));
    }
    const profile: AgentProfile = {
      id: old?.profile.id ?? randomUUID(), name, providerId: preset.id, baseUrl, models, hasKey: !!secret,
      checkedAt, revision: randomUUID()
    };
    if (old) {
      const result = this.db.prepare(`UPDATE agent.connection_profiles SET profile = ?, secret = ?
        WHERE id = ? AND json_extract(profile, '$.revision') = ?`).run(JSON.stringify(profile), secret, profile.id, input.revision ?? "");
      if (!result.changes) throw new AgentIssue("프로필 버전 불일치");
    } else {
      this.db.prepare("INSERT INTO agent.connection_profiles (id, profile, secret) VALUES (?, ?, ?)").run(profile.id, JSON.stringify(profile), secret);
    }
    return profile;
  }

  remove(id: string) {
    this.db.prepare("DELETE FROM agent.connection_profiles WHERE id = ?").run(id);
  }

  async connection(id: string, revision: string, selected: string) {
    const { profile, secret } = this.get(id);
    const preset = presetFor(profile.providerId);
    const model = profile.models.find((item) => item.enabled && item.id === selected);
    if (revision !== profile.revision) throw new AgentIssue("프로필 버전 불일치");
    if (!model) throw new AgentIssue("모델 미등록 또는 비활성화");
    if (profile.needsAddressReview) throw new AgentIssue("복구한 프로필 주소 확인 및 저장 필요");
    if (!preset.keyOptional && !secret) throw new AgentIssue("API 키 누락");
    const key = await this.decrypt(secret);
    if (this.get(id).profile.revision !== revision) throw new AgentIssue("프로필 버전 불일치");
    return { profile, model, protocol: preset.protocol, headers: headers(preset, key), baseUrl: address(preset, profile.baseUrl) };
  }
}

export type ProfileStore = AgentProfiles;
module.exports = { AgentProfiles };
