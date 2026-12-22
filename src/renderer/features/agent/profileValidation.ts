import type { ProfileModel, ProviderPreset } from "../../../../electron/agent/contracts.cjs";

export function addressError(preset: ProviderPreset, value: string) {
  if (!preset.editableUrl) return "";
  if (!value.trim()) return "API 기본 주소 누락";
  if (!URL.canParse(value)) return "API 기본 주소 형식 오류";
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (preset.local && !local) return "API 기본 주소 오류 (로컬 주소만 허용)";
  if (url.username || url.password || url.search || url.hash) return "API 기본 주소 오류 (인증 정보·쿼리·프래그먼트 제외)";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return "API 기본 주소 오류 (HTTPS 필요)";
  return "";
}

export function modelError(item: ProfileModel, minTokens: number) {
  const { maxOutputTokens, temperature } = item.options;
  if (maxOutputTokens != null) {
    if (!Number.isSafeInteger(maxOutputTokens)) return "최대 출력 토큰 정수 입력 필요";
    if (maxOutputTokens < minTokens) return "최대 출력 토큰 설정 범위 초과 (최소 " + minTokens + ")";
    if (item.maxOutputTokens != null && maxOutputTokens > item.maxOutputTokens) {
      return "최대 출력 토큰 설정 범위 초과 (최대 " + item.maxOutputTokens + ")";
    }
  }
  const maxTemperature = item.maxTemperature ?? 2;
  if (item.temperature && temperature != null && (!Number.isFinite(temperature) || temperature < 0 || temperature > maxTemperature)) {
    return "Temperature 설정 범위 초과 (0~" + maxTemperature + ")";
  }
  return "";
}
