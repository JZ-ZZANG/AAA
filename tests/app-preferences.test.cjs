const test = require("node:test");
const assert = require("node:assert/strict");
const { importRendererModule } = require("./helpers/import-renderer.cjs");

test("기존 앱 설정을 읽고 누락된 기본값을 채운 뒤 같은 키에 저장한다", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const stored = new Map([["aaa-preferences", JSON.stringify({
    theme: "dark",
    shortcuts: { home: "Ctrl+H" },
    stickers: { favoriteEmojiIds: ["1F600"] },
    classificationAreas: { project: { sidebarTagIds: ["character"] } }
  })]]);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key) => stored.get(key), setItem: (key, value) => stored.set(key, value) }
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });

  const { loadAppPreferences } = await importRendererModule("preferences/app-preferences.ts");
  const { writeStoredPreferences } = await importRendererModule("preferences/storage.ts");
  const { savedShortcuts } = await importRendererModule("preferences/shortcuts.ts");
  const { readStickerFavoriteIds } = await importRendererModule("features/stickers/favorites.ts");
  const preferences = loadAppPreferences();
  assert.equal(preferences.theme, "dark");
  assert.equal(preferences.fontFamily, "pretendard");
  assert.equal(preferences.uiScale, 100);
  assert.equal(preferences.promptFontSize, 14);
  assert.equal(preferences.projectThumbnailRatio, "square");
  assert.equal(preferences.shortcuts.home, "Ctrl+H");
  assert.equal(preferences.shortcuts.settings, "F12");
  assert.equal(preferences.censorship.confidence, 50);
  assert.deepEqual(preferences.classificationAreas, { project: { sidebarTagIds: ["character"] } });
  assert.equal(savedShortcuts().home, preferences.shortcuts.home);
  assert.deepEqual(readStickerFavoriteIds(), ["1f600"]);

  writeStoredPreferences({ ...preferences, theme: "light", fontFamily: "malgun", uiScale: 125, promptFontSize: 24 });
  assert.equal(JSON.parse(stored.get("aaa-preferences")).theme, "light");
  assert.equal(loadAppPreferences().fontFamily, "malgun");
  assert.equal(loadAppPreferences().uiScale, 125);
  assert.equal(loadAppPreferences().promptFontSize, 24);
  for (const projectThumbnailRatio of ["portrait", "landscape", "square"]) {
    writeStoredPreferences({ ...preferences, ratio: "landscape", projectThumbnailRatio });
    const restored = loadAppPreferences();
    assert.equal(restored.projectThumbnailRatio, projectThumbnailRatio);
    assert.equal(restored.ratio, "landscape");
  }
  writeStoredPreferences({ ...preferences, fontFamily: "unknown", uiScale: 0, promptFontSize: 999, projectThumbnailRatio: "unknown" });
  assert.equal(loadAppPreferences().projectThumbnailRatio, "square");
  assert.equal(loadAppPreferences().uiScale, 100);
  assert.equal(loadAppPreferences().promptFontSize, 14);
  assert.equal(loadAppPreferences().fontFamily, "pretendard");
  stored.set("aaa-preferences", "{");
  assert.equal(loadAppPreferences().theme, "system");
  assert.equal(savedShortcuts().home, "F1");
  assert.deepEqual(readStickerFavoriteIds(), []);
});
