import type { DatabaseSync } from "node:sqlite";
import type {
  AgentConversation, AgentMessage, AgentMessageBody, AgentPreferenceOptions, AgentPreferences, AgentRequestScope, AgentSession, ModelUsage
} from "./contracts.cjs";
import type { HistoryTurn, SessionSummary } from "./context.cjs";
import type { ProfileStore } from "./profiles.cjs";

const { randomUUID } = require("node:crypto");
const { AgentIssue } = require(__filename.endsWith(".cts") ? "./errors.cts" : "./errors.cjs");
const { defaults, ranges, restorePreferences, validatePreferences, sameSummarySettings } = require(__filename.endsWith(".cts") ? "./context.cts" : "./context.cjs");

const sessionColumns = "id, project_id AS projectId, title, created_at AS createdAt, updated_at AS updatedAt";

function sessionTitle(title: string) {
  if (typeof title !== "string" || !title.trim()) throw new AgentIssue("대화 제목 누락");
  return title.trim();
}

class AgentStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync, databasePath: string) {
    this.db = db;
    db.prepare("ATTACH DATABASE ? AS agent").run(databasePath);
    try {
      db.exec("PRAGMA foreign_keys = ON");
      this.transaction(() => db.exec(`
        CREATE TABLE IF NOT EXISTS agent.agent_sessions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          title TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          selected INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS agent.sessions_by_project ON agent_sessions(project_id, updated_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS agent.selected_session ON agent_sessions(project_id) WHERE selected = 1;
        CREATE TABLE IF NOT EXISTS agent.agent_preferences (
          id INTEGER PRIMARY KEY CHECK(id = 1),
          body TEXT NOT NULL CHECK(json_valid(body))
        );
        CREATE TABLE IF NOT EXISTS agent.agent_summaries (
          session_id TEXT PRIMARY KEY REFERENCES agent_sessions(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          content TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent.context_limits (
          session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
          model_key TEXT NOT NULL,
          turns INTEGER NOT NULL CHECK(turns >= 0),
          PRIMARY KEY(session_id, model_key)
        );
        CREATE TABLE IF NOT EXISTS agent.agent_messages (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          position INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          body TEXT NOT NULL CHECK(json_valid(body)),
          UNIQUE(session_id, position)
        );

        -- 두 파일 사이에는 외래 키를 걸 수 없으므로 현재 연결에서만 삭제를 연동한다.
        CREATE TEMP TRIGGER delete_project_conversations AFTER DELETE ON main.projects
        BEGIN
          DELETE FROM agent_sessions WHERE project_id = OLD.id;
        END;
      `));
    } catch (error) {
      db.exec("DETACH DATABASE agent");
      throw error;
    }
  }

  private transaction<T>(operation: () => T): T {
    if (this.db.isTransaction) return operation();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  preferences(): AgentPreferenceOptions {
    const saved = this.db.prepare("SELECT body FROM agent.agent_preferences WHERE id = 1").get();
    const current = saved ? restorePreferences(JSON.parse(String(saved.body))) : structuredClone(defaults);
    return { current, defaults: structuredClone(defaults), ranges };
  }

  backupSettings(profiles: ProfileStore) {
    return { preferences: this.preferences().current, ...profiles.backup() };
  }

  restoreSettings(profiles: ProfileStore, data: ReturnType<AgentStore["backupSettings"]>) {
    if (!data?.preferences) throw new AgentIssue("AI 에이전트 설정 백업 형식 오류");
    this.transaction(() => {
      this.savePreferences(data.preferences);
      profiles.restoreBackup(data);
    });
  }

  savePreferences(input: AgentPreferences): AgentPreferences {
    const next = validatePreferences(input);
    return this.transaction(() => {
      const { current } = this.preferences();
      if (!sameSummarySettings(next, current)) {
        this.db.exec("DELETE FROM agent.agent_summaries");
      }
      if (!sameSummarySettings(next, current) || next.autoReduceContext !== current.autoReduceContext ||
          next.recentTurns !== current.recentTurns || next.decisionTurns !== current.decisionTurns ||
          next.recentChars !== current.recentChars || next.autoSummary !== current.autoSummary ||
          next.summaryInterval !== current.summaryInterval) {
        this.db.exec("DELETE FROM agent.context_limits");
      }
      this.db.prepare("INSERT OR REPLACE INTO agent.agent_preferences (id, body) VALUES (1, ?)").run(JSON.stringify(next));
      return next;
    });
  }

  summary(projectId: string, sessionId: string): SessionSummary | undefined {
    this.getSession(projectId, sessionId);
    const row = this.db.prepare("SELECT position, content FROM agent.agent_summaries WHERE session_id = ?").get(sessionId);
    return row && { position: Number(row.position), content: String(row.content) };
  }

  contextLimit(projectId: string, sessionId: string, modelKey: string): number | undefined {
    this.getSession(projectId, sessionId);
    const row = this.db.prepare("SELECT turns FROM agent.context_limits WHERE session_id = ? AND model_key = ?")
      .get(sessionId, modelKey);
    return row ? Number(row.turns) : undefined;
  }

  saveContextLimit(projectId: string, sessionId: string, modelKey: string, turns: number) {
    this.getSession(projectId, sessionId);
    this.db.prepare("INSERT OR REPLACE INTO agent.context_limits (session_id, model_key, turns) VALUES (?, ?, ?)")
      .run(sessionId, modelKey, turns);
  }

  saveSummary(projectId: string, sessionId: string, summary: SessionSummary, settings: AgentPreferences) {
    this.getSession(projectId, sessionId);
    const { current } = this.preferences();
    if (!current.autoSummary || !sameSummarySettings(current, settings)) return;
    this.transaction(() => {
      this.db.prepare("INSERT OR REPLACE INTO agent.agent_summaries (session_id, position, content) VALUES (?, ?, ?)")
        .run(sessionId, summary.position, summary.content);
      this.db.prepare("DELETE FROM agent.context_limits WHERE session_id = ?").run(sessionId);
    });
  }

  *completedTurns(projectId: string, sessionId: string, before?: number): Generator<HistoryTurn> {
    this.getSession(projectId, sessionId);
    const rows = this.db.prepare(`SELECT request_id, position, json_extract(body, '$.role') AS role,
      json_extract(body, '$.content') AS content FROM agent.agent_messages
      WHERE session_id = ? AND json_extract(body, '$.role') IN ('user', 'assistant')
      AND position < ? AND COALESCE(json_extract(body, '$.cancelled'), 0) = 0
      AND COALESCE(json_array_length(body, '$.toolCalls'), 0) = 0 ORDER BY position DESC`).iterate(sessionId, before ?? Number.MAX_SAFE_INTEGER);
    let answer: { requestId: string; content: string; position: number } | undefined;
    for (const row of rows) {
      if (row.role === "assistant" && row.content) {
        if (answer?.requestId === row.request_id) continue;
        answer = { requestId: String(row.request_id), content: String(row.content), position: Number(row.position) };
      } else if (row.role === "user" && answer?.requestId === row.request_id) {
        yield { question: String(row.content), answer: answer.content, position: answer.position };
        answer = undefined;
      }
    }
  }

  private getSession(projectId: string, sessionId: string): AgentSession {
    const row = this.db.prepare(`SELECT ${sessionColumns} FROM agent.agent_sessions WHERE project_id = ? AND id = ?`)
      .get(projectId, sessionId);
    if (!row) throw new AgentIssue("대화 없음");
    return row as AgentSession;
  }

  list(projectId: string): AgentSession[] {
    return this.db.prepare(`SELECT ${sessionColumns} FROM agent.agent_sessions
      WHERE project_id = ? ORDER BY updated_at DESC, rowid DESC`).all(projectId) as AgentSession[];
  }

  create(projectId: string, title = "새 대화"): AgentSession {
    return this.transaction(() => {
      if (!this.db.prepare("SELECT 1 FROM main.projects WHERE id = ?").get(projectId)) {
        throw new AgentIssue("프로젝트 없음");
      }
      const id = randomUUID();
      const now = new Date().toISOString();
      this.db.prepare("UPDATE agent.agent_sessions SET selected = 0 WHERE project_id = ? AND selected = 1").run(projectId);
      this.db.prepare(`INSERT INTO agent.agent_sessions (id, project_id, title, created_at, updated_at, selected)
        VALUES (?, ?, ?, ?, ?, 1)`).run(id, projectId, sessionTitle(title), now, now);
      return this.getSession(projectId, id);
    });
  }

  private read(session: AgentSession): AgentConversation {
    const rows = this.db.prepare(`SELECT id, session_id AS sessionId, request_id AS requestId, position, created_at AS createdAt, body
      FROM agent.agent_messages WHERE session_id = ? ORDER BY position`).all(session.id);
    const messages = rows.map(({ body, ...metadata }) => ({ ...JSON.parse(String(body)), ...metadata }));
    return { session, messages };
  }

  open(projectId: string, sessionId: string): AgentConversation {
    return this.transaction(() => {
      const conversation = this.read(this.getSession(projectId, sessionId));
      this.db.prepare("UPDATE agent.agent_sessions SET selected = 0 WHERE project_id = ? AND selected = 1").run(projectId);
      this.db.prepare("UPDATE agent.agent_sessions SET selected = 1 WHERE project_id = ? AND id = ?").run(projectId, sessionId);
      return conversation;
    });
  }

  conversation(projectId: string, sessionId: string): AgentConversation {
    return this.read(this.getSession(projectId, sessionId));
  }

  restore(projectId: string): AgentConversation | null {
    const session = this.db.prepare(`SELECT ${sessionColumns} FROM agent.agent_sessions
      WHERE project_id = ? ORDER BY selected DESC, updated_at DESC, rowid DESC LIMIT 1`).get(projectId);
    return session ? this.read(session as AgentSession) : null;
  }

  rename(projectId: string, sessionId: string, title: string): AgentSession {
    this.db.prepare("UPDATE agent.agent_sessions SET title = ?, updated_at = ? WHERE project_id = ? AND id = ?")
      .run(sessionTitle(title), new Date().toISOString(), projectId, sessionId);
    return this.getSession(projectId, sessionId);
  }

  delete(projectId: string, sessionId: string) {
    const result = this.db.prepare("DELETE FROM agent.agent_sessions WHERE project_id = ? AND id = ?").run(projectId, sessionId);
    if (!result.changes) throw new AgentIssue("대화 없음");
  }

  question(projectId: string, sessionId: string, id: string): Extract<AgentMessage, { role: "user" }> {
    this.getSession(projectId, sessionId);
    const row = this.db.prepare(`SELECT id, session_id AS sessionId, request_id AS requestId, position, created_at AS createdAt, body
      FROM agent.agent_messages WHERE session_id = ? AND id = ? AND json_extract(body, '$.role') = 'user'`).get(sessionId, id);
    if (!row) throw new AgentIssue("원본 질문 없음");
    const { body, ...metadata } = row;
    return { ...JSON.parse(String(body)), ...metadata };
  }

  private invalidateContext(sessionId: string, position: number) {
    this.db.prepare("DELETE FROM agent.agent_summaries WHERE session_id = ? AND position >= ?").run(sessionId, position);
    this.db.prepare("DELETE FROM agent.context_limits WHERE session_id = ?").run(sessionId);
  }

  deleteMessage(projectId: string, sessionId: string, messageId: string) {
    this.transaction(() => {
      this.getSession(projectId, sessionId);
      const removed = this.db.prepare(`DELETE FROM agent.agent_messages WHERE session_id = ? AND id = ?
        AND json_extract(body, '$.role') IN ('user', 'assistant') RETURNING position`).get(sessionId, messageId);
      if (!removed) throw new AgentIssue("메시지 없음");
      this.invalidateContext(sessionId, Number(removed.position));
      this.db.prepare("UPDATE agent.agent_sessions SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), sessionId);
    });
  }

  appendMessage(scope: AgentRequestScope, body: AgentMessageBody, regenerateId?: string): AgentMessage {
    const { projectId, sessionId } = scope;
    return this.transaction(() => {
      this.getSession(projectId, sessionId);
      const original = regenerateId ? this.question(projectId, sessionId, regenerateId) : null;
      const requestId = original?.requestId ?? scope.requestId;
      const row = this.db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS position FROM agent.agent_messages
        WHERE session_id = ? AND (? IS NULL OR request_id = ?)`).get(sessionId, original?.requestId ?? null, requestId);
      const position = Number(row.position);
      if (original) {
        this.invalidateContext(sessionId, original.position);
        // 위치의 UNIQUE 제약을 유지하면서 원래 질문의 마지막 답변 뒤에 한 칸을 만든다.
        this.db.prepare("UPDATE agent.agent_messages SET position = -position - 1 WHERE session_id = ? AND position >= ?").run(sessionId, position);
        this.db.prepare("UPDATE agent.agent_messages SET position = -position WHERE session_id = ? AND position < 0").run(sessionId);
      }
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      this.db.prepare(`INSERT INTO agent.agent_messages (id, session_id, request_id, position, created_at, body)
        VALUES (?, ?, ?, ?, ?, ?)`).run(id, sessionId, requestId, position, createdAt, JSON.stringify(body));
      this.db.prepare("UPDATE agent.agent_sessions SET updated_at = ? WHERE id = ?").run(createdAt, sessionId);
      return { ...body, id, sessionId, requestId, position, createdAt };
    });
  }

  usage(projectId: string, sessionId: string): ModelUsage[] {
    this.getSession(projectId, sessionId);
    const rows = this.db.prepare(`WITH calls AS (
      SELECT m.position, c.key AS step,
        COALESCE(json_extract(c.value, '$.model'), json_extract(m.body, '$.model')) AS model,
        COALESCE(c.value, json_extract(m.body, '$.usage')) AS usage,
        CASE WHEN c.key IS NULL THEN COALESCE(json_extract(m.body, '$.modelCalls'), 1) ELSE 1 END AS amount
      FROM agent.agent_messages m LEFT JOIN json_each(m.body, '$.callUsage') c
      WHERE m.session_id = ? AND json_extract(m.body, '$.role') = 'assistant'
    )
    SELECT json_extract(model, '$.providerId') AS providerId, json_extract(model, '$.modelId') AS modelId,
      SUM(amount) AS calls, SUM(json_extract(usage, '$.inputTokens')) AS inputTokens,
      SUM(json_extract(usage, '$.cachedInputTokens')) AS cachedInputTokens,
      SUM(json_extract(usage, '$.cacheWriteTokens')) AS cacheWriteTokens,
      SUM(json_extract(usage, '$.outputTokens')) AS outputTokens,
      SUM(json_extract(usage, '$.reasoningTokens')) AS reasoningTokens
      FROM calls GROUP BY providerId, modelId ORDER BY MIN(position), MIN(step)`).all(sessionId);
    return rows.map((row) => ({
      providerId: String(row.providerId), modelId: String(row.modelId), calls: Number(row.calls),
      inputTokens: row.inputTokens == null ? undefined : Number(row.inputTokens),
      ...(row.cachedInputTokens == null ? {} : { cachedInputTokens: Number(row.cachedInputTokens) }),
      ...(row.cacheWriteTokens == null ? {} : { cacheWriteTokens: Number(row.cacheWriteTokens) }),
      outputTokens: row.outputTokens == null ? undefined : Number(row.outputTokens),
      reasoningTokens: row.reasoningTokens == null ? undefined : Number(row.reasoningTokens)
    }));
  }
}

export type AgentHistoryStore = AgentStore;
module.exports = { AgentStore };
