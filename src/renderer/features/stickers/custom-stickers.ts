export const CUSTOM_STICKERS_EVENT = "aaa-custom-stickers-changed";

export function publishCustomStickers(stickers) {
  window.dispatchEvent(new CustomEvent(CUSTOM_STICKERS_EVENT, { detail: stickers }));
}
