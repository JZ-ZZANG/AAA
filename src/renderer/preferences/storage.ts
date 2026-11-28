const PREFERENCES_KEY = "aaa-preferences";

export function readStoredPreferences() {
  return JSON.parse(localStorage.getItem(PREFERENCES_KEY) || "{}");
}

export function writeStoredPreferences(preferences: object) {
  localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
}
