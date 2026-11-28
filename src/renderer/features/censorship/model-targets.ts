export const CENSOR_TARGET_OPTIONS: Array<[string, string]> = [["nipple", "유두"], ["vulva", "여성기"], ["anus", "항문"], ["penis", "남성기"], ["testicles", "고환"], ["x_ray", "엑스레이"], ["cross_section", "단면"]];

export function parseCensorTargets(value) {
  return [...new Set(String(value || "").split(/[,\r\n]+/).map((item) => item.trim()).filter(Boolean))];
}

export function formatCensorTargets(targets) {
  return (Array.isArray(targets) ? targets : []).map((target) => String(target).trim()).filter(Boolean).join(", ");
}
