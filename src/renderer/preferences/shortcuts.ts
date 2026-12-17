import { readStoredPreferences } from "./storage";

export const DEFAULT_SHORTCUTS = {
  home: "F1",
  projects: "F2",
  tools: "F3",
  settings: "F12"
};
export const DEFAULT_CENSOR_SHORTCUTS = { previous: "Z", manualToggle: "X", next: "C", originalPreview: "Q", brushEraserToggle: "A", methodCycle: "S", shapeToggle: "D", sidebarToggle: "/", undo: "Ctrl+Z", redo: "Ctrl+Y", brushIncrease: "WheelUp", brushDecrease: "WheelDown", hardnessIncrease: "Ctrl+WheelUp", hardnessDecrease: "Ctrl+WheelDown", opacityIncrease: "Shift+WheelUp", opacityDecrease: "Shift+WheelDown", zoomIncrease: "Alt+WheelUp", zoomDecrease: "Alt+WheelDown" };

export function shortcutFromEvent(event) {
  if (["Control", "Shift", "Alt", "Meta"].includes(event.key)) return "";
  return `${event.ctrlKey ? "Ctrl+" : ""}${event.shiftKey ? "Shift+" : ""}${event.altKey ? "Alt+" : ""}${event.key.length === 1 ? event.key.toUpperCase() : event.key}`;
}

export function matchesShortcut(event, shortcut) { return shortcutFromEvent(event).toLowerCase() === shortcut.toLowerCase(); }
export function pageShortcuts(saved, defaults = DEFAULT_SHORTCUTS) {
  const keys = Object.keys(DEFAULT_SHORTCUTS);
  const result = { ...defaults };
  const used = new Set<string>();
  for (const key of keys) {
    const value = saved?.[key];
    if (typeof value === "string" && value && !used.has(value.toLowerCase())) {
      result[key] = value;
      used.add(value.toLowerCase());
    } else {
      result[key] = "";
    }
  }
  for (const key of keys) {
    if (result[key]) continue;
    const candidates = [defaults[key], ...Object.values(DEFAULT_SHORTCUTS)];
    result[key] = candidates.find((value) => !used.has(value.toLowerCase()))!;
    used.add(result[key].toLowerCase());
  }
  return result;
}
export function savedShortcuts() { try { return pageShortcuts(readStoredPreferences().shortcuts); } catch { return DEFAULT_SHORTCUTS; } }
export function savedCensorShortcuts() { try { return { ...DEFAULT_CENSOR_SHORTCUTS, ...readStoredPreferences().censorShortcuts }; } catch { return DEFAULT_CENSOR_SHORTCUTS; } }

export function wheelShortcutFromEvent(event) {
  return `${event.ctrlKey ? "Ctrl+" : ""}${event.shiftKey ? "Shift+" : ""}${event.altKey ? "Alt+" : ""}${event.deltaY < 0 ? "WheelUp" : "WheelDown"}`;
}

export function matchesInputShortcut(event, shortcut) {
  const current = event.type === "wheel" ? wheelShortcutFromEvent(event) : shortcutFromEvent(event);
  return current.toLowerCase() === shortcut.toLowerCase();
}
