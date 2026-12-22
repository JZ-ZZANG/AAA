import type { AgentError } from "./contracts.cjs";

// 서버의 자유 형식 메시지에는 요청 내용이나 인증 정보가 포함될 수 있다.
function codeText(value: unknown): string {
  if (typeof value === "number" && Number.isInteger(value)) return String(value);
  return typeof value === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,79}$/.test(value) &&
    !/^(sk-|AIza|Bearer)/i.test(value) ? value : "";
}

function withCode(label: string, code: string, status?: number) {
  const parts = status ? ["HTTP " + status] : [];
  if (code && code !== String(status)) parts.push(code);
  return parts.length ? label + " (" + parts.join(" · ") + ")" : label;
}

function systemFailure(label: string, error: any) {
  const code = codeText(error?.cause?.code) || codeText(error?.code) ||
    (error?.name === "TimeoutError" ? "TimeoutError" : "");
  return withCode(label, code);
}

class AgentIssue extends Error {}

function issueMessage(error: unknown, fallback: string) {
  return error instanceof AgentIssue ? error.message : systemFailure(fallback, error);
}

const settings = new Map([
  ["temperature", "Temperature"], ["model", "모델 ID"], ["model_id", "모델 ID"],
  ["max_output_tokens", "최대 출력 토큰"], ["max_tokens", "최대 출력 토큰"],
  ["max_completion_tokens", "최대 출력 토큰"], ["reasoning.effort", "추론 강도"],
  ["reasoning_effort", "추론 강도"], ["reasoning", "추론 강도"], ["output_config.effort", "추론 강도"],
  ["api_key", "API 키"], ["stream_options", "스트리밍 옵션"], ["stream", "스트리밍"]
]);

function isContextLimit(code: string, status: number | undefined, param: string | undefined, message: string) {
  if (/^(context_length_exceeded|input_too_long|prompt_too_long|context_window_exceeded)$/i.test(code)) return true;
  if ((status !== 400 && status !== 422) || /^max_(?:output_|completion_)?tokens$/i.test(param ?? "")) return false;
  return /\bprompt is too long\b/i.test(message) ||
    /\binput token count\b.*\bexceeds?\b.*\bmaximum\b/i.test(message) ||
    /\bmaximum context length is [\d,]+ tokens\b.*\b(?:requested|resulted in)\b/i.test(message) ||
    /\binput (?:length )?exceeds (?:the )?(?:model's )?(?:maximum )?context (?:window|length)\b/i.test(message);
}

function apiFailure(detail: any, status?: number, fallback = "모델 요청 실패"): AgentError {
  const rawCode = codeText(detail?.code);
  const code = (rawCode !== String(status) && rawCode) || codeText(detail?.status) || codeText(detail?.type);
  const message = typeof detail === "string" ? detail : typeof detail?.message === "string" ? detail.message : "";
  const param = codeText(detail?.param) ||
    message.match(/\b(temperature|max_output_tokens|max_completion_tokens|max_tokens|reasoning[._]effort|output_config\.effort|stream_options)\b/i)?.[0].toLowerCase();
  const field = settings.get(param) || param;
  let category: AgentError["code"] = "unsupported";
  let label = fallback;
  let retryable = status >= 500 || !status;
  if (status === 401 || status === 403 || /^(invalid_api_key|authentication_error|permission_error)$/.test(code)) {
    category = "authentication";
    label = "API 키 인증·권한 오류";
  } else if (status === 429 || /^(rate_limit_error|rate_limit_exceeded|insufficient_quota)$/.test(code)) {
    category = "rate_limit";
    label = "호출 제한 또는 잔액 부족";
    retryable = true;
  } else if (isContextLimit(code, status, param, message)) {
    category = "context_limit";
    label = "입력 한도 초과";
  } else if (code === "model_not_found" || code === "invalid_model") {
    label = "모델 ID 오류";
  } else if ([400, 404, 422].includes(status) && (
    code === "tools_not_supported" || (param === "tools" && code === "unsupported_parameter") ||
    /(?:does not support|doesn't support|unsupported) (?:tools|tool calls?|function calling)\b|(?:tools|tool calling|tool use|function calling) (?:is |are )?not supported\b/i.test(message)
  )) {
    category = "tools_unsupported";
    label = "도구 호출 미지원";
  } else if (field) {
    const range = /range|too_large|too_small|below_minimum|above_maximum/.test(code) || /out of range|must be between/i.test(message);
    label = field + (range ? " 설정 범위 초과" : " 설정 오류");
  } else if (!status) {
    category = "invalid_response";
  }
  return { code: category, message: withCode(label, code, status), retryable };
}

async function httpFailure(response: Response, fallback?: string) {
  const body: any = await response.json().catch(() => null);
  return apiFailure(body?.error ?? body, response.status, fallback);
}

module.exports = { AgentIssue, issueMessage, apiFailure, httpFailure, systemFailure };
