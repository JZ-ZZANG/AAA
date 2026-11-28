import { DEFAULT_CENSORSHIP } from "../features/censorship/settings";
import { DEFAULT_STICKERS } from "../features/stickers/favorites";
import { DEFAULT_CENSOR_SHORTCUTS, DEFAULT_SHORTCUTS } from "./shortcuts";
import { readStoredPreferences } from "./storage";

const DEFAULT_PREFERENCES = {
  theme: "system",
  columns: 4,
  ratio: "square",
  shortcuts: DEFAULT_SHORTCUTS,
  censorShortcuts: DEFAULT_CENSOR_SHORTCUTS,
  censorship: DEFAULT_CENSORSHIP,
  stickers: DEFAULT_STICKERS
};

export function loadAppPreferences() {
  try {
    const stored = readStoredPreferences();
    return {
      ...DEFAULT_PREFERENCES,
      ...stored,
      shortcuts: { ...DEFAULT_SHORTCUTS, ...stored.shortcuts },
      censorShortcuts: { ...DEFAULT_CENSOR_SHORTCUTS, ...stored.censorShortcuts },
      censorship: { ...DEFAULT_CENSORSHIP, ...stored.censorship },
      stickers: { ...DEFAULT_STICKERS, ...stored.stickers }
    };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}
