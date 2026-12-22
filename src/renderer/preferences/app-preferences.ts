import { DEFAULT_CENSORSHIP } from "../features/censorship/settings";
import { DEFAULT_STICKERS } from "../features/stickers/favorites";
import { DEFAULT_CENSOR_SHORTCUTS, DEFAULT_FIND_SHORTCUTS, DEFAULT_SHORTCUTS, pageShortcuts, restoreFindShortcuts } from "./shortcuts";
import { readStoredPreferences } from "./storage";

export const FONT_OPTIONS = [
  { id: "pretendard", label: "프리텐다드" },
  { id: "system", label: "시스템 기본" },
  { id: "malgun", label: "맑은 고딕" }
];

export const UI_SCALES = Array.from({ length: 11 }, (_, index) => 75 + index * 5);
export const PROMPT_FONT_SIZES = Array.from({ length: 13 }, (_, index) => index + 12);
export const PROJECT_THUMBNAIL_RATIOS = ["square", "portrait", "landscape"] as const;

const DEFAULT_PREFERENCES = {
  theme: "system",
  uiScale: 100,
  promptFontSize: 14,
  fontFamily: "pretendard",
  projectStartPage: "work",
  projectThumbnailRatio: "square",
  columns: 4,
  ratio: "square",
  shortcuts: DEFAULT_SHORTCUTS,
  findShortcuts: DEFAULT_FIND_SHORTCUTS,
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
      projectThumbnailRatio: PROJECT_THUMBNAIL_RATIOS.includes(stored.projectThumbnailRatio)
        ? stored.projectThumbnailRatio : DEFAULT_PREFERENCES.projectThumbnailRatio,
      uiScale: UI_SCALES.includes(stored.uiScale) ? stored.uiScale : DEFAULT_PREFERENCES.uiScale,
      promptFontSize: PROMPT_FONT_SIZES.includes(stored.promptFontSize) ? stored.promptFontSize : DEFAULT_PREFERENCES.promptFontSize,
      fontFamily: FONT_OPTIONS.some(({ id }) => id === stored.fontFamily) ? stored.fontFamily : DEFAULT_PREFERENCES.fontFamily,
      shortcuts: pageShortcuts(stored.shortcuts),
      findShortcuts: restoreFindShortcuts(stored.findShortcuts),
      censorShortcuts: { ...DEFAULT_CENSOR_SHORTCUTS, ...stored.censorShortcuts },
      censorship: { ...DEFAULT_CENSORSHIP, ...stored.censorship },
      stickers: { ...DEFAULT_STICKERS, ...stored.stickers }
    };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}
