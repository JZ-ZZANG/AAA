import type { ModelControls, ProviderPreset } from "./contracts.cjs";

const standard = ["low", "medium", "high"];
const extended = [...standard, "xhigh"];
const full = [...extended, "max"];
const allLevels = ["none", "minimal", ...full];

function openAILevels(id: string) {
  if (/chat|deep-research|search-api/.test(id)) return [];
  if (/^gpt-6(?:[.-]|$)/.test(id)) return full;
  if (/^gpt-5-pro(?:-|$)/.test(id)) return ["high"];
  if (/^gpt-5\.\d+-pro(?:-|$)/.test(id)) return ["medium", "high", "xhigh"];
  if (/^gpt-5.*codex/.test(id)) return /^gpt-5(?:\.1)?-codex(?:-mini)?$/.test(id) ? standard : extended;
  if (/^gpt-5\.6(?:-|$)/.test(id)) return ["none", ...full];
  if (/^gpt-5\.[245](?:-|$)/.test(id)) return ["none", ...extended];
  if (/^gpt-5\.1(?:-|$)/.test(id)) return ["none", ...standard];
  if (/^gpt-5(?:-|$)/.test(id)) return ["minimal", ...standard];
  if (/^(?:o1(?!-mini|-preview|-pro)|o3(?!-pro)|o4-mini)(?:-|$)/.test(id)) return standard;
  return [];
}

function geminiLevels(id: string) {
  if (/^gemini-2\.5-flash/.test(id)) return ["none", ...standard];
  if (/^gemini-2\.5-pro/.test(id)) return standard;
  if (/^gemini-3-pro/.test(id)) return ["low", "high"];
  if (/^gemini-3(?:\.\d+)?-flash/.test(id)) return ["minimal", ...standard];
  if (/^gemini-3\.1-pro/.test(id)) return standard;
  if (id === "gemini-helium") return ["minimal", ...extended];
  if (/^gemini-4-(?:neon|hydrogen)/.test(id)) return extended;
  if (/^gemini-4-/.test(id)) return standard;
  return [];
}

function claudeLevels(id: string) {
  if (/^claude-(?:opus-4-[78]|(?:opus|sonnet|haiku|fable|mythos)-5)/.test(id)) return full;
  if (/^claude-opus-4-6/.test(id)) return [...standard, "max"];
  if (/^claude-(?:sonnet-4-6|opus-4-5)/.test(id)) return standard;
  return [];
}

function modelControls(preset: ProviderPreset, modelId: string): ModelControls {
  const id = modelId.toLowerCase().replace(/^models\//, "");
  if (preset.id === "openai") {
    const conditional = /^gpt-5\.[124](?:-(?:mini|nano))?(?:-\d{4}-\d{2}-\d{2})?$/.test(id);
    return { reasoningLevels: openAILevels(id), temperature: conditional || /^gpt-4/.test(id),
      temperatureRequiresNone: conditional };
  }
  if (preset.id === "google") return { reasoningLevels: geminiLevels(id), temperature: true };
  if (preset.id === "anthropic") return {
    reasoningLevels: claudeLevels(id), maxTemperature: 1,
    temperature: /^claude-(?:3-|(?:opus|sonnet|haiku)-4(?:$|-20|-[0-6](?:-|$)))/.test(id)
  };
  if (preset.id === "deepseek" && /^deepseek-v4-/.test(id)) {
    return { reasoningLevels: ["none", "low", "high", "max"], temperature: true, temperatureRequiresNone: true };
  }
  if (preset.id === "xai") {
    if (/^grok-4\.[67](?:-|$)/.test(id)) return { reasoningLevels: extended, temperature: true };
    if (/^grok-4\.5(?:-|$)/.test(id)) return { reasoningLevels: standard, temperature: true };
    if (/^grok-4\.3(?:-|$)/.test(id)) return { reasoningLevels: ["none", "low", "medium"], temperature: true };
  }
  return { reasoningLevels: [], temperature: preset.protocol === "chat" && id !== "deepseek-reasoner" };
}

function reportedControls(providerId: string, entry: any): Partial<ModelControls> | undefined {
  const controls: Partial<ModelControls> = {};
  if (providerId === "anthropic") {
    const effort = entry.capabilities?.effort;
    if (effort?.supported === false) controls.reasoningLevels = [];
    else if (effort?.supported) controls.reasoningLevels = full.filter((level) => effort[level]?.supported === true);
    if (Number.isSafeInteger(entry.max_tokens) && entry.max_tokens > 0) controls.maxOutputTokens = entry.max_tokens;
  }
  if (providerId === "openrouter") {
    const params = entry.supported_parameters;
    if (Array.isArray(params)) {
      controls.temperature = params.includes("temperature");
      controls.outputLimit = params.includes("max_tokens") || params.includes("max_completion_tokens");
    }
    const levels = entry.reasoning?.supported_efforts;
    if (levels === null || Array.isArray(levels)) {
      controls.reasoningLevels = allLevels.filter((level) => (levels === null || levels.includes(level)) &&
        !(level === "none" && entry.reasoning.mandatory));
    }
    const limit = entry.top_provider?.max_completion_tokens;
    if (Number.isSafeInteger(limit) && limit > 0) controls.maxOutputTokens = limit;
  }
  return Object.keys(controls).length ? controls : undefined;
}

module.exports = { modelControls, reportedControls };
