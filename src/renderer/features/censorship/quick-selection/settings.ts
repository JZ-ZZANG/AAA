import { DEFAULT_SELECTION_ANTIALIASING, DEFAULT_SELECTION_SENSITIVITY, MAX_SELECTION_EXPANSION } from "./quick-selection";

const QUICK_SELECTION_SETTINGS_KEY = "aaa-quick-selection-settings";
const DEFAULT_QUICK_SELECTION_SETTINGS = {
  quickSensitivity: DEFAULT_SELECTION_SENSITIVITY,
  quickAntialiasing: DEFAULT_SELECTION_ANTIALIASING,
  quickExpansion: 0
};

export function quickSelectionSetting(value: unknown, maximum: number, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(maximum, Math.round(value))) : fallback;
}

export function savedQuickSelectionSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(QUICK_SELECTION_SETTINGS_KEY) || "{}");
    return {
      quickSensitivity: quickSelectionSetting(saved?.quickSensitivity, 100, DEFAULT_QUICK_SELECTION_SETTINGS.quickSensitivity),
      quickAntialiasing: quickSelectionSetting(saved?.quickAntialiasing, 100, DEFAULT_QUICK_SELECTION_SETTINGS.quickAntialiasing),
      quickExpansion: quickSelectionSetting(saved?.quickExpansion, MAX_SELECTION_EXPANSION, DEFAULT_QUICK_SELECTION_SETTINGS.quickExpansion)
    };
  } catch {
    return DEFAULT_QUICK_SELECTION_SETTINGS;
  }
}

export function saveQuickSelectionSettings(settings: typeof DEFAULT_QUICK_SELECTION_SETTINGS) {
  try {
    localStorage.setItem(QUICK_SELECTION_SETTINGS_KEY, JSON.stringify(settings));
  } catch {}
}
